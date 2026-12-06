import { and, count, eq, isNotNull, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems,
  attachments,
  meetings,
  minutesFiles,
  sections,
} from "@/lib/db/schema";
// Fresh, not cached. Both readers below decide whether this district can move
// its files to Drive, and the district that asks is usually the one that
// connected Drive a minute ago — the exact window in which a cached miss from
// before the save is still the answer on some instances. See
// getTenantSettingFresh.
import { getTenantSettingFresh } from "@/lib/settings";
import {
  getFileMetadata,
  getOrCreatePublicRecordFolder,
  getOrCreateRecordsFolder,
  resolveMeetingDraftFolder,
  uploadFile,
} from "@/lib/google/drive";
import { credentialForTenant, driveCredentialAvailable } from "@/lib/google/drive-credential";
import {
  clearHostedColumns,
  deleteStoredFile,
  driveMigrateCommitValues,
  getFileBuffer,
  storedRefFromRow,
} from "@/lib/storage/files";
import { getFileWritesTo, setFileWritesTo } from "@/lib/storage/writes-to";
import {
  hostedObjectAlreadyGone,
  tenantHostedStorageAvailable,
} from "@/lib/storage/tenant-store";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
// One-way import: the Drive→hosted migration knows nothing about this
// module, and the shared status endpoint has to report both directions.
import { countDriveRemaining, type DriveRemaining } from "@/lib/storage/migrate-to-hosted";

const BATCH = 8;

export type HostedRemaining = {
  attachments: number;
  minutes: number;
  total: number;
};

export type StorageStatus = {
  fileWritesTo: "hosted" | "drive";
  driveConfigured: boolean;
  hostedStorageConfigured: boolean;
  /** Files still in hosted storage — what "Move to Google Drive" would move. */
  remaining: HostedRemaining;
  /** Files still in Drive — what "Move to hosted storage" would copy back. */
  driveRemaining: DriveRemaining;
};

export type MigrateError = { kind: "attachment" | "minutes"; id: string; message: string };

export type MigrateBatchResult = {
  flipped: boolean;
  migrated: number;
  remaining: number;
  errors: MigrateError[];
};

/** Drive id committed, hosted key not yet cleared — resumable leftover. */
export function leftoverHostedObjectKey(row: {
  driveFileId?: string | null;
  storageKey?: string | null;
}): string | null {
  if (!row.driveFileId || !row.storageKey) return null;
  return row.storageKey;
}

/** Delete the hosted object; a missing object is treated as already deleted. */
async function deleteHostedObjectAllowingMissing(
  ref: Parameters<typeof deleteStoredFile>[0],
  tenantId: string
): Promise<void> {
  try {
    await deleteStoredFile(ref, tenantId);
  } catch (err) {
    if (hostedObjectAlreadyGone(err)) return;
    throw err;
  }
}

export async function countHostedRemaining(tenantId: string): Promise<HostedRemaining> {
  const db = await getTenantDb(tenantId);
  const stillHosted = and(isNotNull(attachments.storageKey), isNull(attachments.driveFileId));
  const [attachmentRow] = await db
    .select({ n: count() })
    .from(attachments)
    .where(stillHosted);
  const [minutesRow] = await db
    .select({ n: count() })
    .from(minutesFiles)
    .where(and(isNotNull(minutesFiles.storageKey), isNull(minutesFiles.driveFileId)));
  const attachmentCount = Number(attachmentRow?.n ?? 0);
  const minutesCount = Number(minutesRow?.n ?? 0);
  return {
    attachments: attachmentCount,
    minutes: minutesCount,
    total: attachmentCount + minutesCount,
  };
}

export async function getStorageStatus(tenantId: string): Promise<StorageStatus> {
  const [fileWritesTo, driveRootFolderId, hasCred, remaining, driveRemaining] =
    await Promise.all([
      getFileWritesTo(tenantId),
      getTenantSettingFresh("driveRootFolderId", tenantId),
      driveCredentialAvailable(tenantId),
      countHostedRemaining(tenantId),
      countDriveRemaining(tenantId),
    ]);
  return {
    fileWritesTo,
    driveConfigured: !!(hasCred && driveRootFolderId),
    hostedStorageConfigured: await tenantHostedStorageAvailable(tenantId),
    remaining,
    driveRemaining,
  };
}

export async function validateDriveForMigrate(tenantId: string): Promise<string | null> {
  const rootFolderId = await getTenantSettingFresh("driveRootFolderId", tenantId);
  if (!rootFolderId) {
    return "Set a Google Drive root folder before moving files.";
  }
  if (!(await driveCredentialAvailable(tenantId))) {
    return "Google Drive is not configured for this district.";
  }
  try {
    const cred = await credentialForTenant(tenantId);
    await getFileMetadata(cred, rootFolderId);
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Could not access the Drive root folder: ${message}`;
  }
}

export async function migrateHostedBatch(tenantId: string): Promise<MigrateBatchResult> {
  const validationError = await validateDriveForMigrate(tenantId);
  if (validationError) {
    throw new Error(validationError);
  }

  const current = await getFileWritesTo(tenantId);
  let flipped = false;
  if (current !== "drive") {
    await setFileWritesTo(tenantId, "drive");
    flipped = true;
  }

  const db = await getTenantDb(tenantId);
  const cred = await credentialForTenant(tenantId);
  const errors: MigrateError[] = [];
  let migrated = 0;

  // Crash window: Drive id is set, blob still present. Delete the object and
  // clear storage columns so remaining counts and retries converge.
  await sweepCommittedHostedLeftovers(db, tenantId);

  const attachmentRows = await db
    .select({
      attachment: attachments,
      meeting: meetings,
    })
    .from(attachments)
    .innerJoin(agendaItems, eq(attachments.agendaItemId, agendaItems.id))
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .innerJoin(meetings, eq(sections.meetingId, meetings.id))
    .where(and(isNotNull(attachments.storageKey), isNull(attachments.driveFileId)))
    .limit(BATCH);

  for (const row of attachmentRows) {
    const stored = storedRefFromRow(row.attachment, tenantId);
    if (stored?.kind !== "hosted") continue;
    try {
      // Hosted-era meetings almost never have a Drive folder — folder creation
      // only runs while Drive is configured — so create one here rather than
      // erroring. resolveMeetingDraftFolder persists the new id on the meeting
      // row, so later rows of the same meeting reuse it. Note it resolves the
      // tenant from request context internally, which is fine for the only
      // caller (the superuser migrate route) but means this function cannot
      // move to a cron/workflow without threading tenantId through it.
      const meetingFolderId = await resolveMeetingDraftFolder(cred, row.meeting);
      const buffer = await getFileBuffer(stored, tenantId);
      const uploaded = await uploadFile(
        cred,
        row.attachment.fileName,
        row.attachment.mimeType,
        buffer,
        meetingFolderId
      );
      await db
        .update(attachments)
        .set(
          driveMigrateCommitValues(uploaded.id, uploaded.size, uploaded.webViewLink || null)
        )
        .where(eq(attachments.id, row.attachment.id));
      try {
        await deleteHostedObjectAllowingMissing(stored, tenantId);
        await db
          .update(attachments)
          .set(clearHostedColumns())
          .where(eq(attachments.id, row.attachment.id));
      } catch (err) {
        console.warn(
          `[migrate-to-drive] Blob delete after attachment ${row.attachment.id} failed (non-fatal):`,
          err
        );
      }
      migrated += 1;
    } catch (err) {
      errors.push({
        kind: "attachment",
        id: row.attachment.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const remainingSlots = BATCH - migrated;
  if (remainingSlots > 0) {
    const minutesRows = await db.query.minutesFiles.findMany({
      where: and(isNotNull(minutesFiles.storageKey), isNull(minutesFiles.driveFileId)),
      limit: remainingSlots,
    });
    for (const file of minutesRows) {
      const stored = storedRefFromRow(file, tenantId);
      if (stored?.kind !== "hosted") continue;
      const meeting = await db.query.meetings.findFirst({
        where: eq(meetings.id, file.meetingId),
        columns: { id: true, driveFolderId: true, date: true, title: true },
      });
      if (!meeting) {
        errors.push({ kind: "minutes", id: file.id, message: "Meeting not found" });
        continue;
      }
      try {
        // Same as the attachment loop: hosted-era meetings have no Drive
        // folder yet — create it rather than erroring.
        const meetingFolderId = await resolveMeetingDraftFolder(cred, meeting);
        const buffer = await getFileBuffer(stored, tenantId);
        const folderId = await getOrCreateRecordsFolder(cred, meetingFolderId);
        const uploaded = await uploadFile(cred, file.fileName, file.mimeType, buffer, folderId);
        await db
          .update(minutesFiles)
          .set(
            driveMigrateCommitValues(uploaded.id, uploaded.size, uploaded.webViewLink || null)
          )
          .where(eq(minutesFiles.id, file.id));
        if (!file.isPrivate && !file.publicRecordDriveId) {
          try {
            const publicFolderId = await getOrCreatePublicRecordFolder(
              cred,
              tenantId,
              meeting.date.slice(0, 4)
            );
            const publicCopy = await uploadFile(
              cred,
              file.fileName,
              file.mimeType,
              buffer,
              publicFolderId
            );
            await db
              .update(minutesFiles)
              .set({ publicRecordDriveId: publicCopy.id })
              .where(eq(minutesFiles.id, file.id));
          } catch (err) {
            console.warn(
              `[migrate-to-drive] Public Record copy for minutes ${file.id} failed (non-fatal):`,
              err
            );
          }
        }
        try {
          await deleteHostedObjectAllowingMissing(stored, tenantId);
          await db
            .update(minutesFiles)
            .set(clearHostedColumns())
            .where(eq(minutesFiles.id, file.id));
        } catch (err) {
          console.warn(
            `[migrate-to-drive] Blob delete after minutes ${file.id} failed (non-fatal):`,
            err
          );
        }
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

  const remaining = await countHostedRemaining(tenantId);
  return { flipped, migrated, remaining: remaining.total, errors };
}

async function sweepCommittedHostedLeftovers(
  db: Awaited<ReturnType<typeof getTenantDb>>,
  tenantId: string
): Promise<void> {
  const leftoverAttachments = await db
    .select({
      id: attachments.id,
      storageKey: attachments.storageKey,
      driveFileId: attachments.driveFileId,
    })
    .from(attachments)
    .where(and(isNotNull(attachments.storageKey), isNotNull(attachments.driveFileId)))
    .limit(BATCH);

  for (const row of leftoverAttachments) {
    const key = leftoverHostedObjectKey(row);
    if (!key) continue;
    try {
      await deleteHostedObjectAllowingMissing(
        { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
        tenantId
      );
      await db
        .update(attachments)
        .set(clearHostedColumns())
        .where(eq(attachments.id, row.id));
    } catch (err) {
      console.warn(
        `[migrate-to-drive] Leftover blob delete after attachment ${row.id} failed (non-fatal):`,
        err
      );
    }
  }

  const leftoverMinutes = await db
    .select({
      id: minutesFiles.id,
      storageKey: minutesFiles.storageKey,
      driveFileId: minutesFiles.driveFileId,
    })
    .from(minutesFiles)
    .where(and(isNotNull(minutesFiles.storageKey), isNotNull(minutesFiles.driveFileId)))
    .limit(BATCH);

  for (const row of leftoverMinutes) {
    const key = leftoverHostedObjectKey(row);
    if (!key) continue;
    try {
      await deleteHostedObjectAllowingMissing(
        { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key },
        tenantId
      );
      await db
        .update(minutesFiles)
        .set(clearHostedColumns())
        .where(eq(minutesFiles.id, row.id));
    } catch (err) {
      console.warn(
        `[migrate-to-drive] Leftover blob delete after minutes ${row.id} failed (non-fatal):`,
        err
      );
    }
  }
}
