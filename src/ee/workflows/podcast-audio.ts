import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings as meetingsTable, jobs as jobsTable } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { generatePodcastAudio } from "@/ee/ai/tts";
import { uploadFile, deleteFile, getOrCreateRecordsFolder } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { parsePodcastScript } from "@/lib/podcast-types";

export interface PodcastAudioPayload {
  meetingId: string;
  tenantId: string;
  /** jobs.id row to update as this workflow progresses — see markJob* below. */
  jobId: string;
}

interface MeetingForAudio {
  id: string;
  title: string;
  date: string;
  podcastScript: string | null;
  podcastAudioDriveId: string | null;
  driveFolderId: string | null;
}

// ── Step: load meeting + saved script ─────────────────────────

async function loadMeetingForAudio(meetingId: string, tenantId: string): Promise<MeetingForAudio> {
  "use step";
  // Durable step: resolve the tenant DB explicitly — ambient request context
  // can't be trusted across step suspension.
  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: {
      id: true,
      title: true,
      date: true,
      podcastScript: true,
      podcastAudioDriveId: true,
      driveFolderId: true,
    },
  });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found in tenant ${tenantId}`);
  return meeting;
}

// ── Step: synthesize, delete old file, upload, save ───────────

async function synthesizeAndUpload(meeting: MeetingForAudio, tenantId: string): Promise<void> {
  "use step";
  // Durable step: re-resolved per call rather than threaded in, same rule as
  // the tenant DB handle — never cache a credential across a suspension
  // boundary.
  const cred = await credentialForTenant(tenantId);

  const script = parsePodcastScript(meeting.podcastScript);
  if (!script || script.lines.length === 0) {
    throw new Error("Generate and save a script before creating audio.");
  }

  const audioBuffer = await generatePodcastAudio(script.lines, tenantId);
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error("Audio generation returned no audio. Please try again.");
  }

  // Delete the old audio file from Drive before uploading the new one.
  if (meeting.podcastAudioDriveId) {
    try {
      await deleteFile(cred, meeting.podcastAudioDriveId);
    } catch (err) {
      console.error(`[podcast-audio-workflow] Failed to delete old audio for ${meeting.id}:`, err);
    }
  }

  const fileName = `${meeting.date} ${meeting.title} - Podcast.mp3`;
  // Generated outputs go in the meeting's "Records" subfolder, away from
  // the agenda attachments. Fall back to the root when there's no meeting folder.
  const targetFolderId = meeting.driveFolderId
    ? await getOrCreateRecordsFolder(cred, meeting.driveFolderId)
    : undefined;
  const uploaded = await uploadFile(cred, fileName, "audio/mpeg", audioBuffer, targetFolderId);

  const db = await getTenantDb(tenantId);
  await db
    .update(meetingsTable)
    .set({ podcastAudioDriveId: uploaded.id, updatedAt: new Date() })
    .where(eq(meetingsTable.id, meeting.id));

  console.log(`[podcast-audio-workflow] Audio uploaded for ${meeting.id} (${uploaded.id})`);
}

// ── Steps: job status bookkeeping ─────────────────────────────

async function markJobProcessing(jobId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "PROCESSING", startedAt: new Date() })
    .where(eq(jobsTable.id, jobId));
}

async function markJobCompleted(jobId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "COMPLETED", completedAt: new Date() })
    .where(eq(jobsTable.id, jobId));
}

async function markJobFailed(jobId: string, tenantId: string, errorMessage: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "FAILED", completedAt: new Date(), errorMessage })
    .where(eq(jobsTable.id, jobId));
}

// ── Orchestrator ─────────────────────────────────────────────
//
// Started fire-and-forget via start() from the podcast-audio API route, so
// this runs independently of the HTTP request that triggered it — it keeps
// going even if the browser tab that started it is closed. Progress is
// surfaced to the client by polling the jobs row this workflow updates.

export async function podcastAudioWorkflow(payload: PodcastAudioPayload): Promise<void> {
  "use workflow";
  const { meetingId, tenantId, jobId } = payload;

  await markJobProcessing(jobId, tenantId);
  try {
    const meeting = await loadMeetingForAudio(meetingId, tenantId);
    await synthesizeAndUpload(meeting, tenantId);
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markJobFailed(jobId, tenantId, message);
  }
}
