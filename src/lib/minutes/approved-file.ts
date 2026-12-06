/**
 * File a meeting's approved minutes — the ONE place that writes them.
 *
 * A meeting has exactly one approved-minutes file. Every upload — from the
 * clerk's computer or from Drive, from the minutes page or from Tools — comes
 * through here and replaces whatever was on file before. That used to be two
 * writers that each inserted a new row, a new Records-folder file and a new
 * Public Record copy on every click, so a meeting filed twice and then
 * uploaded once had three identically named "APPROVED MINUTES" files and no
 * way to tell which was the record.
 *
 * Order matters: the new file is written and its row committed BEFORE the old
 * ones are removed, so a failure part-way leaves the meeting with its previous
 * approved copy (or with both, recoverably) — never with none.
 *
 * Deliberately does NOT touch `minutes.status`. The file on record is what
 * the archive, the Print menu and the public view look for; the status gates
 * who may read the in-app draft (`/api/meetings/[id]/minutes`), and flipping it
 * here would publish that draft text to every reader of the meeting.
 */
import { eq } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { minutesFiles } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import {
  deleteFile,
  getOrCreatePublicRecordFolder,
  getOrCreateRecordsFolder,
  resolveMeetingDraftFolder,
  uploadFile,
} from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { isDriveFileInTenantScope } from "@/lib/google/drive-scope";
import {
  deleteStoredFile,
  driveRowValues,
  hostedRowValues,
  putHostedFile,
  headHostedFile,
  storedRefFromRow,
} from "@/lib/storage/files";
import { incomingMinutesPath } from "@/lib/storage/paths";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { getFileWritesTo } from "@/lib/storage/writes-to";

type MinutesFileRow = InferSelectModel<typeof minutesFiles>;

/** "{date} - APPROVED MINUTES - {title}" — every approved file is named this. */
function approvedMinutesBaseName(date: string, title: string): string {
  return `${date} - APPROVED MINUTES - ${title}`;
}

/**
 * Where the bytes come from.
 *
 * `hosted` is an object the browser already PUT to this meeting's incoming
 * minutes prefix (the route has validated the key); `bytes` is anything the
 * server holds in memory — a multipart upload or a Drive-picker download.
 */
type ApprovedMinutesSource =
  | { kind: "bytes"; buffer: Buffer; mimeType: string; ext: string }
  | { kind: "hosted"; storageKey: string; size: number; mimeType: string; ext: string };

export async function fileApprovedMinutes(opts: {
  db: TenantDatabase;
  tenantId: string;
  meeting: { id: string; driveFolderId: string | null; date: string; title: string };
  userId: string;
  source: ApprovedMinutesSource;
}): Promise<MinutesFileRow> {
  const { db, tenantId, meeting, userId, source } = opts;
  const fileName = `${approvedMinutesBaseName(meeting.date, meeting.title)}${source.ext}`;

  const previous = await db.query.minutesFiles.findMany({
    where: eq(minutesFiles.meetingId, meeting.id),
  });
  // A replacement keeps the privacy of what it replaces. Closed-session
  // minutes marked private must not become public — or get a Public Record
  // copy — because someone uploaded a corrected scan.
  const isPrivate = previous.some((f) => f.isPrivate);

  let record: MinutesFileRow;
  if (source.kind === "hosted") {
    [record] = await db
      .insert(minutesFiles)
      .values({
        meetingId: meeting.id,
        fileName,
        mimeType: source.mimeType,
        uploadedBy: userId,
        isPrivate,
        ...hostedRowValues(
          { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: source.storageKey },
          source.size
        ),
      })
      .returning();
  } else if ((await getFileWritesTo(tenantId)) === "hosted") {
    if (!(await tenantHostedStorageAvailable(tenantId))) {
      throw new Error("Hosted file storage is not configured for this district.");
    }
    const key = incomingMinutesPath({
      tenantId,
      meetingId: meeting.id,
      uploadId: crypto.randomUUID(),
      fileName,
    });
    await putHostedFile({ tenantId, key, buffer: source.buffer, contentType: source.mimeType });
    const meta = await headHostedFile(tenantId, key);
    [record] = await db
      .insert(minutesFiles)
      .values({
        meetingId: meeting.id,
        fileName,
        mimeType: source.mimeType,
        uploadedBy: userId,
        isPrivate,
        ...hostedRowValues(
          { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
          meta.size || source.buffer.length
        ),
      })
      .returning();
  } else {
    record = await writeDriveMinutes({
      db,
      tenantId,
      meeting,
      userId,
      fileName,
      mimeType: source.mimeType,
      buffer: source.buffer,
      isPrivate,
    });
  }

  // The new copy is on record — now retire the old ones. Each is best-effort:
  // a Drive or storage hiccup leaves an orphaned file, which is recoverable,
  // while failing here would report an upload that in fact succeeded.
  for (const old of previous) {
    await removeMinutesFileStorage(old, tenantId, "[minutes/approved-file]");
    await db.delete(minutesFiles).where(eq(minutesFiles.id, old.id));
  }

  return record;
}

async function writeDriveMinutes(opts: {
  db: TenantDatabase;
  tenantId: string;
  meeting: { id: string; driveFolderId: string | null; date: string; title: string };
  userId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  isPrivate: boolean;
}): Promise<MinutesFileRow> {
  const { db, tenantId, meeting, fileName, mimeType, buffer } = opts;
  const cred = await credentialForTenant(tenantId);
  // Creates the meeting's Drive folder when it has none yet — an unpublished
  // meeting used to answer "publish the meeting first" here.
  const meetingFolderId = await resolveMeetingDraftFolder(cred, meeting, tenantId);
  const recordsFolderId = await getOrCreateRecordsFolder(cred, meetingFolderId);
  const driveFile = await uploadFile(cred, fileName, mimeType, buffer, recordsFolderId);

  const [record] = await db
    .insert(minutesFiles)
    .values({
      meetingId: meeting.id,
      fileName,
      mimeType,
      uploadedBy: opts.userId,
      isPrivate: opts.isPrivate,
      ...driveRowValues(driveFile.id, driveFile.size, driveFile.webViewLink),
    })
    .returning();

  // Approved minutes are the district's second retention document (the first
  // being the published agenda) — mirror them into the tenant-wide Public
  // Record folder. Hosted minutes skip this: there is no Drive folder to copy
  // into. Best-effort: the file is already saved.
  if (!record.isPrivate) {
    try {
      const publicRecordFolderId = await getOrCreatePublicRecordFolder(
        cred,
        tenantId,
        meeting.date.slice(0, 4)
      );
      const publicRecordFile = await uploadFile(cred, fileName, mimeType, buffer, publicRecordFolderId);
      await db
        .update(minutesFiles)
        .set({ publicRecordDriveId: publicRecordFile.id })
        .where(eq(minutesFiles.id, record.id));
      record.publicRecordDriveId = publicRecordFile.id;
    } catch (err) {
      console.error(
        `[minutes/approved-file] Public Record copy failed for meeting ${meeting.id} (non-fatal):`,
        err
      );
    }
  }
  return record;
}

/**
 * Remove a minutes file's stored bytes: the hosted object, or the Drive file
 * and its Public Record copy. Does not delete the row. Never throws.
 *
 * Drive files are trashed only after confirming they sit in a Shared Drive
 * this tenant has claimed — the platform service account is a member of every
 * district's drive, so a row naming a foreign file would otherwise trash
 * another district's document.
 */
export async function removeMinutesFileStorage(
  file: MinutesFileRow,
  tenantId: string | null,
  logTag: string
): Promise<void> {
  if (!tenantId) return;
  const stored = storedRefFromRow(file, tenantId);
  if (stored?.kind === "hosted") {
    try {
      await deleteStoredFile(stored, tenantId);
    } catch (err) {
      console.error(`${logTag} Hosted delete failed for minutes file ${file.id} (non-fatal):`, err);
    }
    return;
  }
  if (!file.driveFileId) return;
  if (!(await isDriveFileInTenantScope(file.driveFileId, tenantId))) {
    console.warn(
      `${logTag} Refusing to trash Drive file ${file.driveFileId}: ` +
        `not in a Shared Drive claimed by this tenant`
    );
    return;
  }
  try {
    const cred = await credentialForTenant(tenantId);
    await deleteFile(cred, file.driveFileId);
    if (file.publicRecordDriveId) await deleteFile(cred, file.publicRecordDriveId);
  } catch (err) {
    console.error(`${logTag} Drive delete failed for minutes file ${file.id} (non-fatal):`, err);
  }
}
