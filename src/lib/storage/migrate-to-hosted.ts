/**
 * Moving a district's files OUT of Google Drive and into private hosted
 * storage — the mirror of migrate-to-drive.ts, and deliberately not its
 * symmetric twin.
 *
 * Three asymmetries drive the whole design:
 *
 *  1. **The source is not ours to delete.** The forward migration deletes the
 *     hosted object once Drive has the bytes, because that object is storage
 *     the platform rents on the district's behalf and nobody ever sees it.
 *     Going the other way the source is a file sitting in the district's own
 *     Shared Drive — linked from their own documents, inside their retention
 *     record, visible to staff who never log into this app. So this migration
 *     COPIES and leaves the original in place. Deleting a public body's
 *     records out of their own Drive is not a side effect a "move my files"
 *     button gets to have.
 *
 *  2. **That makes the commit atomic.** Because nothing is destroyed, there is
 *     no ordering constraint between the row update and a delete, so the row
 *     goes to hosted in a single UPDATE (`hostedRowValues` sets the hosted
 *     columns and nulls driveFileId together). This matters beyond tidiness:
 *     a row with BOTH backends set is how migrate-to-drive.ts recognises its
 *     own crash window, and its sweep resolves that state by deleting the blob.
 *     If this migration used a two-phase commit it would produce the identical
 *     state with the opposite intended resolution, and a district that ran both
 *     directions would have files deleted out from under a half-finished move.
 *     One statement, no shared state, no ambiguity.
 *
 *  3. **Google-native files cannot come across unchanged.** A Doc, Sheet or
 *     Slides file has no bytes — `alt=media` refuses it. An object store can
 *     only hold a snapshot, so those rows are exported to PDF/XLSX and their
 *     mimeType and file name are rewritten to match what was actually stored.
 *     The living document stays in Drive; what lands here is a point-in-time
 *     copy, and `exportPlanFor` is where that conversion is decided.
 *
 * The crash window that remains is an object written with no row pointing at
 * it. It is bounded to one file per abandoned run and self-healing: the keys
 * are deterministic (see restoredAttachmentPath), so the retry overwrites it.
 */
import { count, eq, isNotNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments, minutesFiles } from "@/lib/db/schema";
import { downloadFile, exportFile } from "@/lib/google/drive";
import { credentialForTenant, driveCredentialAvailable } from "@/lib/google/drive-credential";
import { hostedRowValues, putHostedFile } from "@/lib/storage/files";
import { restoredAttachmentPath, restoredMinutesPath } from "@/lib/storage/paths";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { getFileWritesTo, setFileWritesTo } from "@/lib/storage/writes-to";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";

const BATCH = 8;

export type DriveRemaining = {
  attachments: number;
  minutes: number;
  total: number;
};

export type MigrateToHostedError = {
  kind: "attachment" | "minutes";
  id: string;
  message: string;
};

export type MigrateToHostedResult = {
  flipped: boolean;
  migrated: number;
  remaining: number;
  errors: MigrateToHostedError[];
};

/**
 * How a Google Workspace file has to be stored once it leaves Drive.
 *
 * `null` for everything else — an ordinary PDF, image or DOCX is downloaded
 * byte for byte and keeps the mimeType and name it already had.
 *
 * The chosen formats match `EXPORT_MAP` in `src/lib/upload-source.ts`, which
 * makes the same call when a user picks a Workspace file to attach: a Doc or a
 * deck becomes a PDF, a Sheet becomes XLSX. Districts that took the Drive
 * Picker path already have rows stored exactly this way, so a migrated file
 * and a freshly attached one are indistinguishable afterwards.
 */
export function exportPlanFor(
  mimeType: string,
  fileName: string
): { mimeType: string; fileName: string } | null {
  const target = WORKSPACE_EXPORTS[mimeType];
  if (!target) return null;
  return {
    mimeType: target.mimeType,
    fileName: fileName.toLowerCase().endsWith(target.ext)
      ? fileName
      : `${fileName}${target.ext}`,
  };
}

const WORKSPACE_EXPORTS: Record<string, { mimeType: string; ext: string }> = {
  "application/vnd.google-apps.document": { mimeType: "application/pdf", ext: ".pdf" },
  "application/vnd.google-apps.spreadsheet": {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: ".xlsx",
  },
  "application/vnd.google-apps.presentation": { mimeType: "application/pdf", ext: ".pdf" },
  "application/vnd.google-apps.drawing": { mimeType: "application/pdf", ext: ".pdf" },
};

export async function countDriveRemaining(tenantId: string): Promise<DriveRemaining> {
  const db = await getTenantDb(tenantId);
  const [attachmentRow] = await db
    .select({ n: count() })
    .from(attachments)
    .where(isNotNull(attachments.driveFileId));
  const [minutesRow] = await db
    .select({ n: count() })
    .from(minutesFiles)
    .where(isNotNull(minutesFiles.driveFileId));
  const attachmentCount = Number(attachmentRow?.n ?? 0);
  const minutesCount = Number(minutesRow?.n ?? 0);
  return {
    attachments: attachmentCount,
    minutes: minutesCount,
    total: attachmentCount + minutesCount,
  };
}

/**
 * Can this district move off Drive right now?
 *
 * Note what is NOT required: a `driveRootFolderId`. Reading a file needs its
 * id and a credential, not the folder it sits under, and the district most
 * likely to want its files back is the one that already cleared the folder —
 * which set `fileWritesTo` to hosted and left every existing row still
 * pointing into Drive. Requiring the root folder would lock exactly that
 * district out of the only action that helps them.
 *
 * Hosted storage must be fully configured rather than merely reachable: this
 * flips new uploads to hosted, so a deployment that can read and delete blobs
 * but cannot mint an upload would end up with a disabled upload button.
 */
export async function validateHostedForMigrate(tenantId: string): Promise<string | null> {
  if (!(await tenantHostedStorageAvailable(tenantId))) {
    return "Hosted file storage is not available for this district.";
  }
  if (!(await driveCredentialAvailable(tenantId))) {
    return "Google Drive is not configured for this district, so its files cannot be read.";
  }
  return null;
}

export async function migrateDriveBatch(tenantId: string): Promise<MigrateToHostedResult> {
  const validationError = await validateHostedForMigrate(tenantId);
  if (validationError) {
    throw new Error(validationError);
  }

  const current = await getFileWritesTo(tenantId);
  let flipped = false;
  if (current !== "hosted") {
    await setFileWritesTo(tenantId, "hosted");
    flipped = true;
  }

  const db = await getTenantDb(tenantId);
  const cred = await credentialForTenant(tenantId);
  const errors: MigrateToHostedError[] = [];
  let migrated = 0;

  const attachmentRows = await db.query.attachments.findMany({
    where: isNotNull(attachments.driveFileId),
    limit: BATCH,
  });

  for (const row of attachmentRows) {
    if (!row.driveFileId) continue;
    try {
      const fetched = await fetchDriveBytes(cred, row.driveFileId, row.mimeType, row.fileName);
      const key = restoredAttachmentPath({
        tenantId,
        attachmentId: row.id,
        fileName: fetched.fileName,
      });
      const put = await putHostedFile({
        tenantId,
        key,
        buffer: fetched.buffer,
        contentType: fetched.mimeType,
      });
      // Single statement: hosted columns set and driveFileId cleared together.
      // See the module comment — a row with both set means something else.
      await db
        .update(attachments)
        .set({
          ...hostedRowValues(
            { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: put.key },
            put.size
          ),
          mimeType: fetched.mimeType,
          fileName: fetched.fileName,
        })
        .where(eq(attachments.id, row.id));
      migrated += 1;
    } catch (err) {
      errors.push({
        kind: "attachment",
        id: row.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const remainingSlots = BATCH - migrated;
  if (remainingSlots > 0) {
    const minutesRows = await db.query.minutesFiles.findMany({
      where: isNotNull(minutesFiles.driveFileId),
      limit: remainingSlots,
    });
    for (const file of minutesRows) {
      if (!file.driveFileId) continue;
      try {
        const fetched = await fetchDriveBytes(
          cred,
          file.driveFileId,
          file.mimeType,
          file.fileName
        );
        const key = restoredMinutesPath({
          tenantId,
          minutesFileId: file.id,
          fileName: fetched.fileName,
        });
        const put = await putHostedFile({
          tenantId,
          key,
          buffer: fetched.buffer,
          contentType: fetched.mimeType,
        });
        // publicRecordDriveId is left alone on purpose. It names the district's
        // flat retention copy in their Public Record folder, which this
        // migration does not delete, so the pointer stays true — and nulling it
        // would make a later move back to Drive mint a second copy beside the
        // one already there.
        await db
          .update(minutesFiles)
          .set({
            ...hostedRowValues(
              { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: put.key },
              put.size
            ),
            mimeType: fetched.mimeType,
            fileName: fetched.fileName,
          })
          .where(eq(minutesFiles.id, file.id));
        migrated += 1;
      } catch (err) {
        errors.push({
          kind: "minutes",
          id: file.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const remaining = await countDriveRemaining(tenantId);
  return { flipped, migrated, remaining: remaining.total, errors };
}

/** Download a Drive file, exporting it first when it has no bytes of its own. */
async function fetchDriveBytes(
  cred: Awaited<ReturnType<typeof credentialForTenant>>,
  driveFileId: string,
  mimeType: string,
  fileName: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const plan = exportPlanFor(mimeType, fileName);
  if (plan) {
    return {
      buffer: await exportFile(cred, driveFileId, plan.mimeType),
      mimeType: plan.mimeType,
      fileName: plan.fileName,
    };
  }
  return {
    buffer: await downloadFile(cred, driveFileId),
    mimeType,
    fileName,
  };
}
