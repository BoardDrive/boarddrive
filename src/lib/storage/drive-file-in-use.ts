import { eq, type InferSelectModel } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { attachments, minutesFiles, minutesGoogleDocs, meetings } from "@/lib/db/schema";

type Meeting = InferSelectModel<typeof meetings>;

/**
 * The meeting's own generated files that can sit in its Drive folder. Every
 * `*DriveId` column on `meetings` — keep this in step with the schema.
 */
const MEETING_DRIVE_ID_COLUMNS = [
  "publicPacketDriveId",
  "boardPacketDriveId",
  "publishedAgendaDriveId",
  "publicRecordAgendaDriveId",
  "podcastAudioDriveId",
  "summaryPdfDriveId",
] as const satisfies readonly (keyof Meeting)[];

/**
 * Does any row in this district point at this Drive file?
 *
 * The cleanup DELETE on /api/drive/ingest removes a file that was uploaded
 * and then never ingested, so it has no row yet. The only check it could make
 * on the Drive side is that the file sits in the meeting's folder, and every
 * other item's attachments, the minutes and the meeting's generated PDFs sit
 * there too. A file something already records is never "never ingested".
 */
export async function driveFileInUse(
  db: TenantDatabase,
  meeting: Pick<Meeting, (typeof MEETING_DRIVE_ID_COLUMNS)[number]>,
  driveFileId: string
): Promise<boolean> {
  if (MEETING_DRIVE_ID_COLUMNS.some((col) => meeting[col] === driveFileId)) return true;
  const [attachment, minutesFile, minutesDoc] = await Promise.all([
    db.query.attachments.findFirst({ where: eq(attachments.driveFileId, driveFileId), columns: { id: true } }),
    db.query.minutesFiles.findFirst({
      where: eq(minutesFiles.driveFileId, driveFileId),
      columns: { id: true },
    }),
    db.query.minutesGoogleDocs.findFirst({
      where: eq(minutesGoogleDocs.driveFileId, driveFileId),
      columns: { id: true },
    }),
  ]);
  return Boolean(attachment || minutesFile || minutesDoc);
}

export { MEETING_DRIVE_ID_COLUMNS };
