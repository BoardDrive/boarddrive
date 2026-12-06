import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { jobs } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import type { Role } from "@/lib/types";

/** Roles that may check audio generation progress — mirrors the editor gate. */
const EDITOR_ROLES: Role[] = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"];

// GET /api/meetings/[id]/podcast-audio/status — poll the latest audio
// generation job's progress. Separate from GET .../podcast-audio (which
// streams the audio file itself) so the editor UI can poll cheaply as JSON.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole(...EDITOR_ROLES);
  if ("response" in result) return result.response;

  const gate = await requireFeature("aiPodcastEnabled");
  if (gate) return gate;

  const { id } = await params;
  const db = await getTenantDb();
  const meetingResult = await findMeeting(db, id, { podcastAudioDriveId: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const job = await db.query.jobs.findFirst({
    where: and(eq(jobs.meetingId, id), eq(jobs.type, "PODCAST"), eq(jobs.step, "audio")),
    orderBy: [desc(jobs.createdAt)],
    columns: { id: true, status: true, errorMessage: true },
  });

  return NextResponse.json({
    meetingId: id,
    hasAudio: Boolean(meeting.podcastAudioDriveId),
    job: job ? { id: job.id, status: job.status, errorMessage: job.errorMessage } : null,
  });
}
