import type { DriveCredential } from "./drive-credential";
import { getFileMetadata } from "./drive";
import { getTenantSetting } from "@/lib/settings";

/** A Drive API 404, in either shape googleapis throws. */
export function isDriveNotFoundError(e: unknown): boolean {
  const status =
    (e as { code?: number })?.code ??
    (e as { response?: { status?: number } })?.response?.status;
  return status === 404;
}

/**
 * Did this Drive read fail because the file itself is gone (deleted or moved
 * out of the district's Shared Drive), rather than because the district's
 * Drive connection is broken?
 *
 * Drive answers 404 for both: a file that no longer exists, and every file
 * once the service account has lost access to the Shared Drive. The second is
 * a district-wide outage and must keep reporting as one. So a 404 counts as a
 * missing file only when the same credential can still see the district's
 * root folder. With no root folder recorded, or a root check that fails for
 * any reason, the answer is no and the caller reports the original error as
 * before.
 */
export async function isMissingDriveFile(
  err: unknown,
  cred: DriveCredential,
  tenantId: string
): Promise<boolean> {
  if (!isDriveNotFoundError(err)) return false;
  const rootFolderId = await getTenantSetting("driveRootFolderId", tenantId);
  if (!rootFolderId) return false;
  try {
    await getFileMetadata(cred, rootFolderId);
    return true;
  } catch {
    // The root is not visible either: the connection is what failed. The
    // caller logs and reports the original error; this probe's own failure
    // adds nothing to it.
    return false;
  }
}
