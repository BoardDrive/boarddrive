/**
 * The server half of "export to Google is a one-way door" — and of Finalize,
 * its in-app twin (`finalized-doc.ts`), which closes the same door.
 *
 * The editors stop offering the fields once a meeting's minutes have been
 * exported, but a UI that declines to show a control is not a lock — a tab
 * opened before the export still holds a live editor, and its autosave debounce
 * will happily PUT into a record the district has declared frozen. The write
 * would land in rows nobody reads any more, which is the quieter half of the
 * harm: the person typing believes they are correcting the minutes.
 *
 * So every route that writes minutes asks here first. One row is enough to
 * freeze the meeting for everyone, whoever exported it and wherever it went —
 * the same rule the page uses to decide it is read-only, for the same reason.
 * Two people editing two copies of the record is precisely what the one-way
 * door exists to prevent, and it does not stop being true because the second
 * person's copy is a stale browser tab.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { minutesFinalized, minutesGoogleDocs } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";

/** Branch on this rather than matching the prose. */
export const MINUTES_FROZEN_CODE = "minutes-exported";
const MINUTES_FINALIZED_CODE = "minutes-finalized";

/**
 * A 409 when this meeting's minutes have moved to Google or been finalized,
 * otherwise null.
 *
 * Shaped like `requireFeature` — a response or nothing — so a caller adds one
 * line next to the gate it already has.
 */
export async function requireMinutesEditable(
  db: TenantDatabase,
  meetingId: string
): Promise<NextResponse | null> {
  const [exported, finalized] = await Promise.all([
    db.query.minutesGoogleDocs.findFirst({
      where: eq(minutesGoogleDocs.meetingId, meetingId),
      columns: { id: true },
    }),
    db.query.minutesFinalized.findFirst({
      where: eq(minutesFinalized.meetingId, meetingId),
      columns: { id: true },
    }),
  ]);

  if (exported) {
    return NextResponse.json(
      {
        error:
          "These minutes have moved to Google Docs. Edit them there — this draft is read-only.",
        code: MINUTES_FROZEN_CODE,
      },
      { status: 409 }
    );
  }
  if (finalized) {
    return NextResponse.json(
      {
        error:
          "These minutes have been finalized. Edit the finalized document — this draft is read-only.",
        code: MINUTES_FINALIZED_CODE,
      },
      { status: 409 }
    );
  }
  return null;
}
