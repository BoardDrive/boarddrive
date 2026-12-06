import { deleteFile } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { isDriveFileInTenantScope } from "@/lib/google/drive-scope";
import { deleteStoredFile, storedRefFromRow } from "@/lib/storage/files";
import type { FileRow } from "@/lib/storage/types";

/**
 * Remove the bytes behind attachment rows that have just been deleted.
 *
 * Call it AFTER the rows are gone, with the rows the delete returned (or read
 * just before it). Deleting an item or a section takes its attachment rows
 * with it by cascade, so without this their files stayed live — in Drive, a
 * private item's included — while the dialog said they had been removed.
 *
 * Every attachment's Drive file is the app's own copy in the meeting folder
 * (uploads land there; Drive Picker goes through /api/drive/copy-from-drive),
 * so trashing it never touches a district's original document. Links and
 * HTML pastes have no bytes and are skipped.
 *
 * Never throws. A file left behind is cosmetic (hosted orphans are swept);
 * deleting another district's file is not recoverable, so a hosted key outside
 * this tenant's prefix or a Drive file outside its claimed Shared Drive is
 * left alone and logged.
 */
export async function removeAttachmentFiles(
  rows: (FileRow & { id: string })[],
  tenantId: string | null,
  logTag: string,
): Promise<void> {
  if (!tenantId) return;
  for (const row of rows) {
    let stored: ReturnType<typeof storedRefFromRow> = null;
    try {
      stored = storedRefFromRow(row, tenantId);
    } catch (err) {
      console.warn(`${logTag} attachment ${row.id}: stored ref out of tenant scope — leaving object alone:`, err);
      continue;
    }
    if (stored?.kind === "hosted") {
      try {
        await deleteStoredFile(stored, tenantId);
      } catch (err) {
        console.warn(`${logTag} attachment ${row.id}: hosted file deletion failed (non-fatal):`, err);
      }
    } else if (row.driveFileId) {
      const inScope = await isDriveFileInTenantScope(row.driveFileId, tenantId).catch(() => false);
      if (!inScope) {
        console.warn(
          `${logTag} attachment ${row.id}: refusing to trash Drive file ${row.driveFileId}: not in a Shared Drive claimed by this tenant`,
        );
        continue;
      }
      try {
        await deleteFile(await credentialForTenant(tenantId), row.driveFileId);
      } catch (err) {
        console.warn(`${logTag} attachment ${row.id}: Drive file deletion failed (non-fatal):`, err);
      }
    }
  }
}
