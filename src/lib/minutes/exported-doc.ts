/**
 * Read a meeting's minutes back out of Google, once they live there — or out
 * of the finalized document, when the district finishes minutes in BoardDrive
 * instead (`finalized-doc.ts`). Either way the frozen rows are not the record.
 *
 * The export is a one-way door (`google-doc-export.ts`): after it the Doc is
 * the record and the `itemMinutes` / `sectionMinutes` rows are a frozen copy of
 * whatever was true at hand-over. Anything that wants to READ the minutes after
 * that point has to read the Doc, and this is the one place that does it.
 *
 * Built for the AI quality review, which was the feature that exposed the gap:
 * it went on reading the stale rows, so a spelling fixed in Google was still
 * reported and a fact changed in Google was not caught. A review of a document
 * nobody is editing is worse than no review — it is confidently wrong about the
 * board's own record.
 *
 * **The Doc cannot be read.** A personal export belongs to one person's
 * Google account, and the review runs in whatever session asked for it, so the
 * token may be gone or revoked. Falling back to the frozen rows would
 * reintroduce exactly the bug this file exists to fix, so it throws.
 *
 * The text is returned whole, closed session included: the secretary may keep a
 * board version with closed session and strip it by hand for the public one, and
 * the review is superuser-only.
 */
import { eq } from "drizzle-orm";
import { minutesFinalized, minutesGoogleDocs } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { exportFileAsText, type DriveUploadAuth } from "@/lib/google/drive";
import { credentialForTenant, driveCredentialAvailable } from "@/lib/google/drive-credential";
import { getUserDriveAccessToken } from "@/lib/google/user-drive-token";
import { finalizedHtmlToText } from "./finalized-html";

/** Thrown when a meeting's minutes are in Google but the Doc will not open. */
export class ExportedMinutesUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportedMinutesUnreadableError";
  }
}

/**
 * Whichever Google identity can see this row's Doc: the district's service
 * account for a Shared Drive export, or the exporter's own token for one that
 * went to their My Drive under `drive.file`.
 *
 * Shared with the export route, which asks the same question to read a
 * `modifiedTime` before disconnecting.
 */
export async function minutesExportAuth(
  row: { userId: string; location: string },
  tenantId: string | null
): Promise<DriveUploadAuth | null> {
  if (row.location === "district") {
    if (!tenantId) return null;
    return { kind: "credential", cred: await credentialForTenant(tenantId) };
  }
  const token = await getUserDriveAccessToken(row.userId, tenantId ?? undefined);
  if (token) return { kind: "userToken", accessToken: token };
  // The exporter's Google account is gone (left the district, revoked the
  // grant). A personal export made since the "Save to" choice is shared with
  // the district's service account as a reader (`shareMinutesExport`), so the
  // district can still read its own minutes back. An older export was never
  // shared and fails at the read, which is what it did before.
  if (tenantId && (await driveCredentialAvailable(tenantId))) {
    return { kind: "credential", cred: await credentialForTenant(tenantId) };
  }
  return null;
}

/**
 * The meeting's export as a non-viewer-specific choice: district first, then
 * the oldest personal row.
 *
 * `findExport` in the route answers a viewer's question ("which Doc do I get,
 * and can I open it"). This answers the meeting's ("which Doc IS the record"),
 * because there is one stored review per meeting and it cannot be a reading of
 * whichever copy the person who pressed the button happens to own.
 */
/**
 * The meeting's export row, as the map for re-imposing privacy on the prose.
 * Exported for the PDF-snapshot actions (`approved-snapshot.ts`), which ask
 * the identical question — "which Doc IS the record" — before exporting it to
 * PDF rather than reading it back as text.
 */
export async function findMinutesGoogleDocRow(db: TenantDatabase, meetingId: string) {
  return recordRow(db, meetingId);
}

async function recordRow(db: TenantDatabase, meetingId: string) {
  const rows = await db.query.minutesGoogleDocs.findMany({
    where: eq(minutesGoogleDocs.meetingId, meetingId),
  });
  if (rows.length === 0) return null;
  const byAge = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return byAge.find((r) => r.location === "district") ?? byAge[0]!;
}

export interface ExportedMinutes {
  /** The document as plain text, closed session included. */
  text: string;
  source: "google-doc" | "finalized";
}

/**
 * The exported minutes for this meeting, or null when it has not been exported.
 *
 * @throws ExportedMinutesUnreadableError when the Doc exists but Google will
 *   not hand it over.
 */
export async function readExportedMinutes(
  db: TenantDatabase,
  meetingId: string,
  tenantId: string | null
): Promise<ExportedMinutes | null> {
  const finalized = await db.query.minutesFinalized.findFirst({
    where: eq(minutesFinalized.meetingId, meetingId),
    columns: { html: true },
  });
  if (finalized) {
    const text = finalizedHtmlToText(finalized.html);
    if (!text.trim()) {
      throw new ExportedMinutesUnreadableError("The finalized minutes document is empty.");
    }
    return { text, source: "finalized" };
  }

  const row = await recordRow(db, meetingId);
  if (!row) return null;

  const auth = await minutesExportAuth(row, tenantId);
  if (!auth) {
    throw new ExportedMinutesUnreadableError(
      row.location === "district"
        ? "These minutes live in the district's Google Drive, which this deployment cannot reach right now."
        : "These minutes live in a personal Google Drive and the Google account they were exported with is no longer connected, so they cannot be read back."
    );
  }

  let text: string;
  try {
    const buffer = await exportFileAsText(auth, row.driveFileId);
    text = buffer.toString("utf8");
  } catch (err) {
    console.error(`[exported-doc] could not read ${row.driveFileId}:`, err);
    throw new ExportedMinutesUnreadableError(
      "Google would not return the exported minutes document. Check that it still exists and try again."
    );
  }

  if (!text.trim()) {
    throw new ExportedMinutesUnreadableError(
      "The exported minutes document came back empty."
    );
  }

  return { text, source: "google-doc" };
}
