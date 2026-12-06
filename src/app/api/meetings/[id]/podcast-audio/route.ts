import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, jobs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { serveDriveFileWithRange } from "@/lib/google/serve-drive-file";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { requireFeature } from "@/lib/features-server";
import { getReviewPreviewAudience, meetingHiddenFromViewer } from "@/lib/db/queries";
import { getTenantId } from "@/lib/tenant";
import { podcastAudioWorkflow } from "@/ee";
import { parsePodcastScript } from "@/lib/podcast-types";
import type { Role } from "@/lib/types";
import { requireAiQuota } from "@/lib/ai-quota";
import { boardAudioWindowOpen } from "@/lib/permissions";

/** Roles that may generate audio — mirrors podcast-script's EDITOR_ROLES. */
const EDITOR_ROLES: Role[] = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"];

// GET /api/meetings/[id]/podcast-audio
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER");
  if ("response" in result) return result.response;
  const gate = await requireFeature("aiPodcastEnabled");
  if (gate) return gate;
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { podcastAudioDriveId: true, status: true, date: true, podcastAudioVisibleToBoard: true },
  });

  if (!meeting || !meeting.podcastAudioDriveId) {
    return NextResponse.json({ error: "Audio not available" }, { status: 404 });
  }

  // The status gate used to be `status === "DRAFT"` alone, which let a board
  // member outside the district's Review preview audience stream the podcast of
  // a meeting in REVIEW as soon as podcastAudioVisibleToBoard was set. Ask the
  // same question every other meeting surface asks. No embargo/hideFromPublic
  // layer here: the route requires a session, and both only bind anonymous
  // callers.
  const audience = await getReviewPreviewAudience();
  if (meetingHiddenFromViewer(meeting.status, result.user, audience)) {
    return NextResponse.json({ error: "Audio not available" }, { status: 404 });
  }

  // Board-level (non-admin) roles only get the audio if this specific meeting
  // has been toggled visible to them, and the tenant hasn't disabled the
  // podcast feature entirely. Admin-tier roles always have access.
  if (result.user.role === "BOARD_MEMBER" || result.user.role === "BOARD_PRESIDENT") {
    if (!meeting.podcastAudioVisibleToBoard || !boardAudioWindowOpen(meeting.date)) {
      return NextResponse.json({ error: "Audio not available" }, { status: 404 });
    }
  }

  // getTenantDb() above already threw if there were no tenant context.
  const downloadTenantId = await getTenantId();
  const cred = downloadTenantId ? await credentialForTenant(downloadTenantId) : PLATFORM_DRIVE;
  // Range-aware, like attachment files: an <audio> element seeks by asking
  // for a byte range, and the whole-file 200 this used to send made every
  // skip, scrub or seek start the episode again from 0:00.
  return serveDriveFileWithRange({
    request,
    cred,
    driveFileId: meeting.podcastAudioDriveId,
    // No size is stored for the audio; the helper asks Drive for the true one.
    fileSize: 0,
    contentType: "audio/mpeg",
    disposition: "inline",
    cacheControl: "private, max-age=3600",
    extraHeaders: { "Accept-Ranges": "bytes" },
  });
}

// POST /api/meetings/[id]/podcast-audio — kick off audio synthesis as a
// durable background workflow. Runs independently of this request/response —
// it keeps going even if the browser tab is closed. Returns 202 immediately;
// the client polls GET .../podcast-audio/status for progress.
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole(...EDITOR_ROLES);
  if ("response" in result) return result.response;
  const postGate = await requireFeature("aiPodcastEnabled");
  if (postGate) return postGate;

  // Charge this district's daily AI allowance. After the auth, plan, and
  // capability gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;
  const db = await getTenantDb();

  const { id } = await params;
  const meetingResult = await findMeeting(db, id, { id: true, podcastScript: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const script = parsePodcastScript(meeting.podcastScript);
  if (!script || script.lines.length === 0) {
    return NextResponse.json(
      { error: "Generate and save a script before creating audio." },
      { status: 400 }
    );
  }

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const [job] = await db
    .insert(jobs)
    .values({
      meetingId: id,
      type: "PODCAST",
      step: "audio",
      status: "PENDING",
      payload: JSON.stringify({}),
    })
    .returning({ id: jobs.id });

  try {
    await start(podcastAudioWorkflow, [{ meetingId: id, tenantId, jobId: job.id }]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/meetings/[id]/podcast-audio] failed to start workflow:", message);
    await db
      .update(jobs)
      .set({ status: "FAILED", completedAt: new Date(), errorMessage: message })
      .where(eq(jobs.id, job.id));
    return NextResponse.json(
      { error: "Could not start audio generation. Please try again." },
      { status: 502 }
    );
  }

  return NextResponse.json({ meetingId: id, jobId: job.id, status: "PENDING" }, { status: 202 });
}
