/**
 * What a minutes export (PDF, Google Doc copy) prints from: the finalized
 * document once there is one, else the draft rows — step 2 offers the same
 * downloads as step 3, and the Word route has always served both.
 *
 * Once the draft has moved to Google Docs the rows are a frozen copy of what
 * was handed over, a week behind the record, so the draft is refused rather
 * than exported (the same reason the draft page hides its downloads then).
 */
import { eq } from "drizzle-orm";
import { minutesGoogleDocs } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { buildMinutesDocxArgs, loadMinutesLetterhead, type MinutesDocxArgs } from "./docx-args";
import type { MinutesLetterhead } from "./finalized-doc";
import { loadMinutesFinalized } from "./finalized-server";

export type MinutesExportSource =
  | { kind: "finalized"; html: string; letterhead: MinutesLetterhead }
  | { kind: "draft"; args: MinutesDocxArgs };

/** `"exported"` when the draft has moved to Google Docs; null when the meeting does not exist. */
export async function loadMinutesExportSource(
  db: TenantDatabase,
  meetingId: string,
  tenantId: string | null
): Promise<MinutesExportSource | "exported" | null> {
  const finalized = await loadMinutesFinalized(db, meetingId);
  if (finalized) {
    const letterhead = await loadMinutesLetterhead(db, meetingId);
    return letterhead ? { kind: "finalized", html: finalized.html, letterhead } : null;
  }

  const exported = await db.query.minutesGoogleDocs.findFirst({
    where: eq(minutesGoogleDocs.meetingId, meetingId),
    columns: { id: true },
  });
  if (exported) return "exported";

  const args = await buildMinutesDocxArgs(db, meetingId, tenantId);
  return args ? { kind: "draft", args } : null;
}
