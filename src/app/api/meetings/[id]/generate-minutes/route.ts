import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { start } from "workflow/api";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, settings, jobs, meetingTranscripts } from "@/lib/db/schema";
import { eq, asc, desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { typeLabels } from "@/lib/config";
import { runMinutesPipeline, segmentedMinutesWorkflow, trackAiDispatch, type MinuteInput } from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { requireFeature, featureEnabled } from "@/lib/features-server";
import { getFileParents } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { parseIncomingMinutesAudioKey } from "@/lib/storage/paths";
import { requireAiQuota } from "@/lib/ai-quota";
import { parseYoutubeUrl } from "@/lib/youtube-url";
import { aiVisibleSections, aiVisibleItems, recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import type { MinutesJobRunner } from "@/lib/minutes-job-staleness";
import { getTenantSetting } from "@/lib/settings";
import {
  MINUTES_NARRATIVE_LENGTH_SETTING_KEY,
  detailLevelForLength,
  parseMinutesNarrativeLength,
} from "@/lib/minutes-narrative-length";

// Fluid Compute: Allow long synchronous post-response work for the pipeline.
// 800s = 13m20s, comfortably covers a 2-hour meeting (transcription + LLM + email).
// The pipeline budgets itself against this number (FUNCTION_BUDGET_MS in
// src/ee/minutes/pipeline.ts) so it fails itself — with a job row and an email
// — before the platform kills the invocation. Change both together.
export const maxDuration = 800;

type DetailLevel = "brief" | "summary" | "legal";

/**
 * The length is the district's setting (`minutesNarrativeLength`, Settings →
 * Minutes Tools → AI Minutes), not a field on the request — the Run dialog no
 * longer asks. A `detailLevel` an older client still sends is ignored.
 *
 * What a level changes is the narrative prose in each item's `summary`, and
 * only that. Every level uses the same prompt structure below it, so all of
 * them still capture motions verbatim, individual votes, vote tallies,
 * attendance, public comments, the same number of timestamped key points, and
 * the OMA citations on closed-session motions. A shorter level is a shorter
 * narrative of the same record, not a thinner record.
 *
 * `legal` (1.0 multiplier, 500-word cap per item) is what was running when a
 * two-hour meeting hit the 800s function timeout, so it is not offered until
 * that budget question has an answer. Its prompt is untouched and still
 * editable in the prompt admin.
 */
// POST /api/meetings/[id]/generate-minutes
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
  if (gate) return gate;

  // Charge this district's daily AI allowance. After the auth, plan, and
  // capability gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;
  const db = await getTenantDb();

  const { id } = await params;
  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const incomingForm = await request.formData();
  const inputType = incomingForm.get("inputType") as string;
  if (!inputType || !["audio", "video", "transcript", "previous"].includes(inputType)) {
    return NextResponse.json({ error: "Invalid input type" }, { status: 400 });
  }


  // Build the input payload for the pipeline based on the source type.
  // Audio arrives as a Drive file id: the browser uploads straight to Drive
  // via the resumable session route, sidestepping the serverless body cap.
  let input: MinuteInput;
  if (inputType === "video") {
    const url = incomingForm.get("youtubeUrl") as string;
    if (!url) return NextResponse.json({ error: "YouTube URL is required" }, { status: 400 });
    const parsed = parseYoutubeUrl(url);
    if (!parsed) {
      return NextResponse.json(
        { error: "URL must be a youtube.com or youtu.be link" },
        { status: 400 }
      );
    }
    input = { kind: "youtube", url: parsed };
  } else if (inputType === "audio") {
    // A Drive file id or a hosted storage key, both minted by
    // /audio-upload-session. An `audioUrl` form field used to be accepted here
    // as an alternative and handed to the STT provider unverified, which let
    // any caller aim the fetch at an internal address. No UI ever sent it, so
    // it is gone rather than hardened. The Drive id's parentage check runs
    // further down; the hosted key is checked here.
    const driveFileId = (incomingForm.get("audioDriveFileId") as string | null)?.trim();
    const storageKey = (incomingForm.get("audioStorageKey") as string | null)?.trim();
    const mimeType = (incomingForm.get("audioMimeType") as string | null) ?? undefined;
    if (storageKey) {
      // Hosted: the key was minted by /audio-upload-session and names the
      // meeting it was minted for. Checked against THIS meeting so a caller
      // cannot transcribe a recording uploaded for another one; the tenant
      // prefix check inside the parser keeps it in this district's bucket.
      let parsed: { meetingId: string } | null;
      try {
        parsed = parseIncomingMinutesAudioKey(storageKey, tenantId);
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.meetingId !== id) {
        return NextResponse.json(
          { error: "Audio file does not belong to this meeting" },
          { status: 403 }
        );
      }
      input = { kind: "audio-hosted", storageKey, mimeType };
    } else if (!driveFileId) {
      return NextResponse.json(
        {
          error:
            "audioDriveFileId or audioStorageKey is required — upload the audio via the audio-upload-session route first",
        },
        { status: 400 }
      );
    } else {
      input = { kind: "audio-drive", driveFileId, mimeType };
    }
  } else if (inputType === "previous") {
    // The latest transcript an earlier run stored for THIS meeting. Picked
    // here rather than taken from the form, so a caller cannot point one
    // meeting's minutes at another meeting's transcript.
    const [stored] = await db
      .select({ id: meetingTranscripts.id })
      .from(meetingTranscripts)
      .where(eq(meetingTranscripts.meetingId, id))
      .orderBy(desc(meetingTranscripts.createdAt))
      .limit(1);
    if (!stored) {
      return NextResponse.json(
        { error: "No previous transcript is stored for this meeting" },
        { status: 404 }
      );
    }
    input = { kind: "stored", meetingId: id, transcriptId: stored.id };
  } else {
    const file = incomingForm.get("transcriptFile") as File | null;
    if (!file) return NextResponse.json({ error: "Transcript file is required" }, { status: 400 });
    const text = await file.text();
    input = { kind: "transcript", text };
  }

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        with: { items: { orderBy: [asc(agendaItems.sortOrder)] } },
      },
    },
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  // Confirm an audio-drive file id actually lives in this meeting's draft folder.
  // Without this, a SUPERUSER could pass any Drive file id readable by the
  // platform service account and have its contents transcribed and emailed back.
  if (input.kind === "audio-drive") {
    if (!meeting.driveFolderId) {
      return NextResponse.json(
        { error: "Meeting has no Drive folder; upload audio via the audio-upload-session route first" },
        { status: 400 }
      );
    }
    let parents: string[];
    try {
      // Same tenantId already resolved above — must match what
      // /audio-upload-session resolved when it minted the session this file
      // id came from.
      const cred = await credentialForTenant(tenantId);
      parents = await getFileParents(cred, input.driveFileId);
    } catch (err) {
      console.error("[generate-minutes] Drive metadata lookup failed:", err);
      return NextResponse.json(
        { error: "Could not verify audio file ownership" },
        { status: 502 }
      );
    }
    if (!parents.includes(meeting.driveFolderId)) {
      return NextResponse.json(
        { error: "Audio file does not belong to this meeting" },
        { status: 403 }
      );
    }
  }

  const districtSetting = await db.query.settings.findFirst({
    where: eq(settings.key, "districtName"),
  });
  const districtName = districtSetting?.value || "School District";

  // Strip private sections, private items, and attachments — the LLM only needs
  // the public outline. The per-item filter matters as much as the per-section
  // one: an item flagged private inside a public section is still closed
  // session, and used to be sent. See src/lib/ai-privacy.ts.
  const meetingForPipeline = {
    title: meeting.title,
    date: meeting.date,
    type: typeLabels[meeting.type] || meeting.type,
    sections: aiVisibleSections(meeting.sections).map((s) => ({
      id: s.id,
      title: s.title,
      isPrivate: false,
      items: aiVisibleItems(s.items).map((i) => ({
        id: i.id,
        title: i.title,
        description: i.description ?? "",
        recommendedAction: i.recommendedAction ?? "",
        recommendedActionType: i.recommendedActionType,
        attachments: [],
      })),
    })),
  };

  const disclosureRowId = await recordAiSend({
    meetingId: meeting.id,
    actorUserId: auth.user.id,
    actorLabel: auth.user.email ?? auth.user.name ?? auth.user.id,
    detail: "AI minutes generated from public agenda content",
    tenantId,
  });

  // Decided before the row is written so the row can say who owns it: a
  // reader treats an over-age single-pass job as dead, and must not do that to
  // a durable segmented run (src/lib/minutes-job-staleness.ts).
  const segmented = await featureEnabled("minutesSegmentedEnabled");
  // A segmented run writes every length itself; the level only sets the
  // prompt for its motions and votes and the single-pass fallback, so it gets
  // the fuller one whatever the one-version setting says.
  const detailLevel: DetailLevel = segmented
    ? "summary"
    : detailLevelForLength(
        parseMinutesNarrativeLength(
          await getTenantSetting(MINUTES_NARRATIVE_LENGTH_SETTING_KEY, tenantId).catch(() => null)
        )
      );
  const jobPayload = (runner: MinutesJobRunner) =>
    JSON.stringify({
      inputType,
      detailLevel,
      recipient: auth.user.email,
      runner,
      // Kept so the minutes drawer can open the video at the moment an item
      // was discussed (src/lib/minutes-source-window.ts). Already parsed to a
      // youtube.com / youtu.be URL above.
      ...(input.kind === "youtube" ? { youtubeUrl: input.url } : {}),
    });

  // Persist a job row up front so the UI / cron / ops can observe progress.
  const [job] = await db
    .insert(jobs)
    .values({
      meetingId: meeting.id,
      type: "AUTO_MINUTES",
      status: "PENDING",
      payload: jobPayload(segmented ? "segmented" : "single-pass"),
    })
    .returning({ id: jobs.id });

  const recipients = [auth.user.email];

  // Segmented minutes run as a durable workflow instead, started rather than
  // awaited. It owns the job row from here — its own status writes, its own
  // per-item steps, and its own fallback to the single-pass pipeline when the
  // alignment cannot be trusted.
  //
  // The capability is checked at DISPATCH rather than inside the workflow so
  // this stays a true kill switch: turn it off and the next run takes the
  // single-pass path below, unchanged, with no in-flight job stranded in a
  // workflow nobody is going to resume.
  if (segmented) {
    try {
      await start(segmentedMinutesWorkflow, [
        {
          meetingId: meeting.id,
          tenantId,
          jobId: job.id,
          input,
          detailLevel,
          recipients,
          districtName,
          disclosureRowId,
        },
      ]);
      return NextResponse.json(
        { jobId: job.id, segmented: true, message: "Meeting submitted for processing." },
        { status: 202 }
      );
    } catch (err) {
      // The job row already exists. Returning an error here would strand it
      // PENDING with nothing running it; the single-pass path below is a
      // complete answer to the same request, so take it instead.
      console.error(
        "[/api/meetings/[id]/generate-minutes] segmented workflow did not start — running single-pass:",
        err
      );
      // Non-fatal: a row left saying "segmented" is only exempt from the
      // abandoned-job rule, and the run below must start regardless.
      await db
        .update(jobs)
        .set({ payload: jobPayload("single-pass") })
        .where(eq(jobs.id, job.id))
        .catch((e) =>
          console.error("[/api/meetings/[id]/generate-minutes] runner update failed:", e)
        );
    }
  }

  // Hand off the long-running pipeline to Next.js's after() so we can return
  // a 202 immediately. With Fluid Compute (maxDuration=800), the after()
  // callback can run for the full function budget after the response is sent.
  after(async () => {
    // Tracked around the whole pipeline rather than at the model call: the
    // minutes run dispatches more than once (the minutes themselves, the board
    // brief, the cover-date check), and the row should name every model the
    // meeting's content reached, not the first one.
    // The route has already returned by now, so this stamp is the only chance
    // to complete the row — hence a finally rather than a post-success call.
    // `tenantId` is required: after() runs without the request context that
    // getTenantDb() reads headers from.
    await trackAiDispatch(
      () =>
        runMinutesPipeline({
          jobId: job.id,
          tenantId,
          meetingId: meeting.id,
          recipients,
          meeting: meetingForPipeline,
          districtName,
          detailLevel,
          input,
        }),
      (dispatch) => stampAiSend(disclosureRowId, dispatch, tenantId)
    );
  });

  return NextResponse.json(
    { jobId: job.id, message: "Meeting submitted for processing. Check your email for results." },
    { status: 202 }
  );
}
