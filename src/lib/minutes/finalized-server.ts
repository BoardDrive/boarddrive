/**
 * Reading a meeting's finalized minutes — shared by the route and the page,
 * so the RSC can hand the editor its document without a client round trip.
 */
import { eq } from "drizzle-orm";
import { minutesFinalized, users } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { parseLetterhead, type MinutesFinalizedDoc } from "./finalized-doc";

/** The meeting's finalized document, or null when it has not been finalized. */
export async function loadMinutesFinalized(
  db: TenantDatabase,
  meetingId: string
): Promise<MinutesFinalizedDoc | null> {
  const row = await db.query.minutesFinalized.findFirst({
    where: eq(minutesFinalized.meetingId, meetingId),
  });
  if (!row) return null;

  const finalizer = row.finalizedBy
    ? await db.query.users.findFirst({
        where: eq(users.id, row.finalizedBy),
        columns: { name: true, email: true },
      })
    : null;

  return {
    html: row.html,
    letterhead: parseLetterhead(row.letterhead),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    // The save route moves updatedAt only when the HTML actually changes.
    edited: row.updatedAt.getTime() > row.createdAt.getTime(),
    finalizedByName: finalizer?.name || finalizer?.email || null,
  };
}
