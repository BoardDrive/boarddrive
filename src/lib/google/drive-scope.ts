/**
 * "Is this Drive file ours?" — the tenant boundary for Drive file IDs.
 *
 * Database-per-tenant isolation does not extend into Drive: a row in tenant
 * A's database can name a file sitting in tenant B's drive. Whether that
 * matters depends on which credential is doing the work:
 *
 *  - **Platform account** — a member of every district's Shared Drive, so it
 *    will happily read or trash the named file whoever it belongs to. Nothing
 *    in Drive says which drive belongs to which tenant, so `driveClaims`
 *    (control DB) has to, and this module is what consults it.
 *  - **A district's own account** — only ever a member of that district's
 *    drive, so a file in someone else's drive simply does not resolve. The
 *    claim check still runs and still has to pass; it is now confirming a
 *    boundary Drive is already enforcing rather than standing in for one.
 *
 * The resolution below therefore runs under the SAME credential that would
 * perform the operation being guarded. Resolving under the platform account
 * while the delete runs under a district's own (or vice versa) would be
 * answering a question about the wrong identity — and, once the platform
 * account is removed from a converted district's drive, resolving under it
 * would fail closed forever: every delete would drop the database row and
 * silently leave the file behind in Drive.
 */
import { resolveSharedDriveId } from "./drive";
import { credentialForTenant } from "./drive-credential";
import { getDriveClaim } from "@/lib/db/drive-claims";

/**
 * True when `driveFileId` lives inside a Shared Drive that `tenantId` has
 * claimed, as seen by that tenant's own Drive credential.
 *
 * Fails closed on every uncertainty — an unresolvable file, a file that is not
 * inside a Shared Drive at all (a My Drive item shared with the service
 * account, which nothing can attribute to a tenant), an unclaimed drive, or a
 * drive claimed by somebody else. "Unclaimed" counts as *not* ours on purpose:
 * `checkDriveAvailability()` treats unclaimed drives as available because it
 * is answering "may this tenant take this drive during setup", which is a
 * different question from "does this tenant already own this file".
 */
export async function isDriveFileInTenantScope(
  driveFileId: string,
  tenantId: string
): Promise<boolean> {
  let sharedDriveId: string | null;
  try {
    // Falls back to the platform account for a district that has no verified
    // key of its own, so this is unchanged for them.
    const cred = await credentialForTenant(tenantId);
    sharedDriveId = await resolveSharedDriveId(cred, driveFileId);
  } catch (err) {
    console.error("[drive-scope] shared drive resolution failed:", err);
    return false;
  }
  if (!sharedDriveId) return false;

  try {
    const claim = await getDriveClaim(sharedDriveId);
    return claim?.tenantId === tenantId;
  } catch (err) {
    console.error("[drive-scope] claim lookup failed:", err);
    return false;
  }
}
