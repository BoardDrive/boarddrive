import { getTenantDb } from "@/lib/db/tenant-db";
import { settings } from "@/lib/db/schema";
import { getTenantSetting, getTenantSettings, clearSettingsCache } from "@/lib/settings";
import { isFileWritesTo, type FileWritesTo } from "./types";

export const FILE_WRITES_TO_KEY = "fileWritesTo";

/** Tenant setting that names the district Shared Drive folder. */
const DRIVE_ROOT_FOLDER_KEY = "driveRootFolderId";

export function inferFileWritesToFromValues(values: {
  fileWritesTo?: string | null;
  driveRootFolderId?: string | null;
}): FileWritesTo {
  if (isFileWritesTo(values.fileWritesTo)) return values.fileWritesTo;
  return values.driveRootFolderId ? "drive" : "hosted";
}

export async function getFileWritesTo(tenantId: string): Promise<FileWritesTo> {
  const values = await getTenantSettings(
    [FILE_WRITES_TO_KEY, DRIVE_ROOT_FOLDER_KEY],
    tenantId
  );
  if (isFileWritesTo(values[FILE_WRITES_TO_KEY])) {
    return values[FILE_WRITES_TO_KEY];
  }
  // Persist the inference so connecting Drive later cannot silently flip a
  // hosted district onto Drive writes.
  const inferred = inferFileWritesToFromValues({
    fileWritesTo: values[FILE_WRITES_TO_KEY],
    driveRootFolderId: values[DRIVE_ROOT_FOLDER_KEY],
  });
  await setFileWritesTo(tenantId, inferred);
  return inferred;
}

export async function inferFileWritesTo(tenantId: string): Promise<FileWritesTo> {
  const folder = await getTenantSetting(DRIVE_ROOT_FOLDER_KEY, tenantId);
  return folder ? "drive" : "hosted";
}

/**
 * May a GENERATED artifact be written into this district's Drive?
 *
 * The upload paths have always honoured `fileWritesTo` — `resolveUploadMode`
 * for attachments, an explicit branch in the minutes route. The artifact
 * writers did not: they gated on `meeting.driveFolderId` instead, or on
 * nothing at all. A folder id is a fact about the meeting's past, not about
 * where the district writes today, so every meeting created during a Drive
 * era kept writing PDFs into Drive long after the district disconnected —
 * and the summary and podcast writers fell back to the Drive ROOT when a
 * meeting had no folder, writing there even for a district that never
 * connected one.
 *
 * Fails closed: no tenant, or a settings read that throws, means no write.
 * Matching `resolveUploadMode`, which fails toward hosted for the same reason
 * — an unknown answer must not be read as permission to touch Drive.
 *
 * Only for artifacts the app can rebuild on demand (the published agenda PDF,
 * the board summary PDF). A writer whose Drive file is the ONLY copy — podcast
 * audio, which `/api/meetings/[id]/podcast-audio` streams straight back out of
 * Drive — must not be gated on this until it has somewhere else to go, or the
 * feature simply breaks.
 */
export async function driveWritesEnabled(
  tenantId: string | null | undefined
): Promise<boolean> {
  if (!tenantId) return false;
  try {
    return (await getFileWritesTo(tenantId)) === "drive";
  } catch {
    return false;
  }
}

export async function setFileWritesTo(
  tenantId: string,
  value: FileWritesTo
): Promise<void> {
  const db = await getTenantDb(tenantId);
  await db
    .insert(settings)
    .values({ key: FILE_WRITES_TO_KEY, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date() },
    });
  clearSettingsCache();
}

export async function backfillFileWritesTo(tenantId: string): Promise<FileWritesTo> {
  const existing = await getTenantSetting(FILE_WRITES_TO_KEY, tenantId);
  if (isFileWritesTo(existing)) return existing;
  const inferred = await inferFileWritesTo(tenantId);
  await setFileWritesTo(tenantId, inferred);
  return inferred;
}
