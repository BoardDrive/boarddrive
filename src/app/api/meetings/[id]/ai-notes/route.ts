import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { jobs, meetingTranscripts, meetings } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { minutesOutputFromJobResult } from "@/ee";
import type { AiGenerationInfo, AiGenerationStatus } from "@/lib/ai-minutes-generation";
import { readSegmentedFallback } from "@/lib/minutes-fallback";
import { ABANDONED_MINUTES_JOB_MESSAGE, isAbandonedMinutesJob } from "@/lib/minutes-job-staleness";

// GET /api/meetings/[id]/ai-notes
// Returns the MinutesOutput from the latest completed AUTO_MINUTES job for a meeting.
// Used by the AI Notes Review modal to show per-item AI-generated summaries and motions.
//
// Alongside it, `generation` describes the NEWEST AUTO_MINUTES job whatever its
// state. Minutes are produced out of band — the generate route returns 202 and
// the pipeline reports by email minutes later — so "the newest job" and "the
// job whose minutes are below" are routinely different rows, and a caller that
// can only see the latter shows a superseded run as the current one.
//
// Deliberately NOT behind requireAiQuota(): that counter is a per-district
// daily *spend* ceiling, and this route spends nothing — it reads a row the
// pipeline already paid for. Charging it here billed a district for opening the
// minutes editor, and would bill it again on every poll while a run is in
// flight. The generate route, which does spend, still charges.
//
// `?status=1` answers with `generation` alone — one job row, no minutes. It is
// what the editor polls while a run is in flight, several times a minute, so
// it must not drag the previous run's whole result along each time.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
  if (gate) return gate;
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true },
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  const statusOnly = req.nextUrl.searchParams.get("status") === "1";
  const [job, latestJob] = await Promise.all([
    statusOnly
      ? null
      : db.query.jobs.findFirst({
          where: and(
            eq(jobs.meetingId, id),
            eq(jobs.type, "AUTO_MINUTES"),
            eq(jobs.status, "COMPLETED")
          ),
          orderBy: [desc(jobs.completedAt)],
          columns: { id: true, result: true, completedAt: true, payload: true },
        }),
    // By createdAt, not completedAt: an in-flight job has no completion time,
    // and it is precisely the in-flight one this needs to find.
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, id), eq(jobs.type, "AUTO_MINUTES")),
      orderBy: [desc(jobs.createdAt)],
      columns: { id: true, status: true, createdAt: true, errorMessage: true, step: true, payload: true },
    }),
  ]);

  // A single-pass run whose invocation was killed never writes FAILED; report
  // it as failed here rather than leave the page polling a dead job.
  const abandoned = latestJob ? isAbandonedMinutesJob(latestJob) : false;
  const generation: AiGenerationInfo | null = latestJob
    ? {
        jobId: latestJob.id,
        status: abandoned ? "FAILED" : (latestJob.status as AiGenerationStatus),
        createdAt: latestJob.createdAt.toISOString(),
        errorMessage: abandoned ? ABANDONED_MINUTES_JOB_MESSAGE : (latestJob.errorMessage ?? null),
        step: latestJob.step ?? null,
        inputType: payloadInputType(latestJob.payload),
      }
    : null;

  if (statusOnly) return NextResponse.json({ generation });

  if (!job?.result) {
    return NextResponse.json(
      {
        error: "No AI Minutes have been generated for this meeting yet",
        // Callers branch on this rather than matching the prose above.
        code: "no-generation",
        generation,
      },
      { status: 404 }
    );
  }

  // A segmented run stores all three narratives per item; this flattens it to
  // the one at each item's default tier so the AI Minutes drawer, the
  // bindings matcher and the .docx keep working — they all speak
  // `minutesOutput`. Nothing is lost: jobs.result still holds every tier.
  const record = minutesOutputFromJobResult(job.result);
  const minutesOutput = record?.minutesOutput ?? null;
  const model = record?.model ?? null;
  const segmented = record?.segmented ?? false;

  if (!minutesOutput) {
    return NextResponse.json(
      {
        error: "AI Minutes data is not available for this generation — it may have been created before this feature was added. Generate AI Minutes again to enable review.",
        code: "legacy-result",
        generation,
      },
      { status: 404 }
    );
  }

  // The recording this run can play back. A segmented run names the transcript
  // it read in its result; a single-pass run stores its transcript under its
  // own job id. (A single-pass re-run on a stored transcript wrote no row of
  // its own, so it has nothing to name here.)
  let transcriptId = record?.transcriptId ?? null;
  if (!transcriptId) {
    const [row] = await db
      .select({ id: meetingTranscripts.id })
      .from(meetingTranscripts)
      .where(and(eq(meetingTranscripts.meetingId, id), eq(meetingTranscripts.jobId, job.id)))
      .limit(1);
    transcriptId = row?.id ?? null;
  }

  return NextResponse.json({
    jobId: job.id,
    generatedAt: job.completedAt,
    minutesOutput,
    model,
    generation,
    // Tells a caller the full four-tier record is available in jobs.result,
    // not just the flattened view above.
    segmented,
    // Why a district on "three versions" got one: the segmented run fell back
    // to single-pass. Read from the displayed run's own payload.
    segmentedFallback: readSegmentedFallback(job.payload),
    // What the shelf's player plays, and what each entry's `sourceWindow`
    // points into. The transcript itself is SUPERUSER-only and is fetched
    // separately (/transcript?format=lines).
    transcriptId,
  });
}

/** `inputType` from the job's request payload (JSON text), or null. */
function payloadInputType(payload: string): string | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as { inputType?: unknown };
    return typeof parsed.inputType === "string" ? parsed.inputType : null;
  } catch {
    return null;
  }
}
