/**
 * GET /api/meetings/[id]/segmentation-preview
 *
 * Run the agenda/transcript alignment for a meeting whose transcript is
 * already stored, and return what it decided — WITHOUT generating a word of
 * minutes.
 *
 * This exists so the riskiest step of the segmented pipeline can be judged on
 * real recordings before anything is built on top of it. Segmentation is the
 * one place where being wrong is worse than the old pipeline rather than
 * merely slower: a boundary in the wrong place files a motion under the wrong
 * section, or drops it. So the answer is made inspectable first — each
 * section with the clock time it was placed at and the words actually spoken
 * there, which is enough to check against the recording by ear.
 *
 * Read-only in every sense: no model output is stored, no job row is written,
 * and nothing here touches the minutes a district already has.
 */
import { NextRequest, NextResponse } from "next/server";
import { asc, desc, eq } from "drizzle-orm";
import { agendaItems, meetingTranscripts, meetings, sections } from "@/lib/db/schema";
import { sectionItemLabel } from "@/lib/agenda-titles";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import {
  alignAgendaToTranscript,
  alignmentSectionRefs,
  transcriptSegmentsFromRow,
  type AgendaSectionRef,
  type SkeletonLine,
} from "@/ee";

const TAG = "[/api/meetings/[id]/segmentation-preview]";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/** The words spoken on a line, trimmed for reading. The model is shown the
 *  whole line; this is only what the response quotes back. */
function spokenAt(skeleton: readonly SkeletonLine[], line: number): string {
  const text = skeleton[line - 1]?.text ?? "";
  return text.length > 240 ? `${text.slice(0, 240).trimEnd()}…` : text;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // SUPERUSER, matching /transcript and /generate-minutes. The response quotes
  // the transcript at each boundary, so it discloses exactly what those do.
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;

  const gate = await requireFeature("minutesSegmentedEnabled");
  if (gate) return gate;

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  }

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const db = await getTenantDb();

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true, title: true },
    with: {
      sections: {
        columns: { id: true, title: true, isPrivate: true },
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            columns: { id: true, title: true, isPrivate: true },
            orderBy: [asc(agendaItems.sortOrder)],
          },
        },
      },
    },
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  // Every section, private ones included: this places sections in TIME, and a
  // closed-session section still occupies part of the recording. Leaving it
  // out would not protect anything — it would hand its minutes to whichever
  // public section precedes it. Its TITLE is masked before the model sees it
  // (alignmentSectionRefs); the response below still shows the real one to
  // the SUPERUSER asking. Private items are left out of what the model sees
  // for the same reason.
  const agenda = meeting.sections;
  if (!agenda.length) {
    return NextResponse.json({ error: "Meeting has no sections to align" }, { status: 404 });
  }

  const [transcript] = await db
    .select()
    .from(meetingTranscripts)
    .where(eq(meetingTranscripts.meetingId, id))
    .orderBy(desc(meetingTranscripts.createdAt))
    .limit(1);
  if (!transcript) {
    return NextResponse.json(
      { error: "No stored transcript for this meeting. Run AI Minute Maker first." },
      { status: 404 }
    );
  }

  const segments = transcriptSegmentsFromRow(transcript.segments);
  const sectionRefs: AgendaSectionRef[] = alignmentSectionRefs(agenda);
  const titleById = new Map(agenda.map((s) => [s.id, s.title]));
  const itemTitleById = new Map(
    agenda.flatMap((s) => s.items.map((i) => [i.id, sectionItemLabel(s.title, i.title)] as const))
  );

  let aligned;
  try {
    aligned = await alignAgendaToTranscript({
      sections: sectionRefs,
      segments,
      durationSeconds: transcript.durationSeconds,
      tenantId,
    });
  } catch (err) {
    // alignAgendaToTranscript is documented not to throw; if that ever stops
    // being true, this route should say so rather than 500 opaquely.
    console.error(`${TAG} alignment threw unexpectedly:`, err);
    return NextResponse.json({ error: "Alignment failed" }, { status: 502 });
  }

  const { result, skeleton, model, modelB } = aligned;

  const base = {
    meeting: { id: meeting.id, title: meeting.title },
    transcript: {
      jobId: transcript.jobId,
      source: transcript.source,
      createdAt: transcript.createdAt,
      durationSeconds: transcript.durationSeconds,
      segments: segments.length,
      outlineLines: skeleton.length,
    },
    model,
    // The corroborating model, and whether it ran at all. A `model-disagreement`
    // failure below is only interpretable next to these — without them the
    // reader cannot tell a real disagreement from a misconfigured pair.
    modelB: modelB ?? null,
    corroborated: !!modelB,
  };

  if (!result.ok) {
    // 200, not an error status: "this recording cannot be segmented" is a real
    // answer to the question asked, and it is the answer that tells you the
    // single-pass pipeline would run for this meeting.
    return NextResponse.json({
      ...base,
      ok: false,
      failure: result.failure,
      wouldFallBackToSinglePass: true,
    });
  }

  return NextResponse.json({
    ...base,
    ok: true,
    windows: result.windows.map((w) => ({
      sectionId: w.sectionId,
      title: titleById.get(w.sectionId) ?? "",
      startLine: w.startLine,
      // What the model chose, before padding widened it.
      anchorAt: formatClock(w.anchorMs),
      // What the generation call would actually read.
      windowStart: formatClock(w.startMs),
      windowEnd: formatClock(w.endMs),
      windowSeconds: Math.round((w.endMs - w.startMs) / 1000),
      // The words spoken at the boundary — the thing you check by ear.
      spokenAtAnchor: spokenAt(skeleton, w.startLine),
      items: w.items.map((item) => ({
        itemId: item.itemId,
        title: itemTitleById.get(item.itemId) ?? "",
        startLine: item.startLine,
        anchorAt: formatClock(item.anchorMs),
        windowStart: formatClock(item.startMs),
        windowEnd: formatClock(item.endMs),
        spokenAtAnchor: spokenAt(skeleton, item.startLine),
      })),
    })),
    unplaced: result.unplacedSectionIds.map((sectionId) => ({
      sectionId,
      title: titleById.get(sectionId) ?? "",
    })),
    // Items of placed sections with no window of their own. Each is written
    // from its section's whole window instead.
    unplacedItems: result.unplacedItemIds.map((itemId) => ({
      itemId,
      title: itemTitleById.get(itemId) ?? "",
    })),
    unassigned: result.unassigned.map((span) => ({
      reason: span.reason,
      from: formatClock(span.startMs),
      to: formatClock(span.endMs),
    })),
  });
}
