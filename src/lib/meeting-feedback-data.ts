import { meetings, meetingFeedback } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import type { FeedbackMeetingDetails } from "@/lib/ai-review-types";

/**
 * The meeting's date, time and location, or null when the meeting does not
 * exist. Doubles as the existence check on POST, and is what the panel shows
 * first for the secretary to confirm by eye.
 */
export async function meetingDetails(
  db: TenantDatabase,
  meetingId: string
): Promise<FeedbackMeetingDetails | null> {
  const row = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { date: true, time: true, location: true },
  });
  return row ?? null;
}

/** The stored review in the shape the panel consumes, or null if none. */
export async function loadFeedback(db: TenantDatabase, meetingId: string) {
  const [row, meeting] = await Promise.all([
    db.query.meetingFeedback.findFirst({
      where: eq(meetingFeedback.meetingId, meetingId),
    }),
    meetingDetails(db, meetingId),
  ]);
  if (!row) return null;
  return {
    meetingId: row.meetingId,
    content: row.content,
    acks: Array.isArray(row.acks) ? row.acks : [],
    model: row.model,
    generatedAt: row.generatedAt.toISOString(),
    meeting,
  };
}

