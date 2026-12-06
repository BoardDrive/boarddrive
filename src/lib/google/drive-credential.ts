/**
 * Which Google credential a piece of Drive work runs under.
 *
 * The platform has historically had exactly one service account, shared by every
 * district. That account is a standing member of every customer's Shared Drive,
 * which makes a single leaked key an every-district problem and is the reason
 * `driveClaims` exists at all — see docs/drive-tenant-oauth-plan.md §1.
 *
 * The fix is a service account per district. This type is the seam that makes
 * that switch possible: it forces every Drive call to say whose credential it is
 * using, the same way `getTenantDb(tenantId)` forces every query to say whose
 * database it is reading. An ambient resolver would be the footgun CLAUDE.md
 * warns about for tenant DB handles, except that here a mistake reaches into
 * another district's Drive rather than their rows.
 *
 * A district gets `{ kind: "tenant" }` once it has a verified key of its own;
 * everything else still resolves to the shared account, so this converts one
 * district at a time rather than as a flag day.
 */
import { getPlatformSetting } from "@/lib/settings";
import { getServiceAccountInfo, isUsable } from "./tenant-service-account";
import { platformFederationConfigured } from "./federation-config";

export type DriveCredential =
  | { kind: "platform" }
  | { kind: "tenant"; tenantId: string };

/**
 * The shared platform service account — every district's Drive, one key.
 *
 * Still the right answer for a district that has not been given its own, and
 * the only answer for platform-level work with no district in view — a
 * single-tenant deployment reading platform settings, for instance.
 *
 * Nothing passes this literally to a Drive call any more. Every remaining use
 * is the `tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE`
 * fallback for a request that resolved no tenant at all.
 */
export const PLATFORM_DRIVE: DriveCredential = { kind: "platform" };

/**
 * The FALLBACK address a district adds to their Shared Drive to let us in,
 * used only for districts with no service account of their own on record.
 *
 * A stable, memorable address rather than the platform account's actual
 * `client_email`, so it survives rotating the credentials behind it. Districts
 * that have their own account are pointed at that district's share address
 * instead (Workspace group email when present, otherwise the SA `client_email`)
 * — see `driveShareEmailFor`, which is what callers should use. Never
 * hardcode either address in UI copy: half the districts would be told to
 * share with an account that isn't theirs and won't be tried.
 */
export const DRIVE_SHARE_EMAIL = process.env.DRIVE_SHARE_EMAIL ?? "share@boarddrive.com";

/**
 * Who to share a district's Drive folder with.
 *
 * Order: stored Workspace group email, then the district SA `client_email`,
 * then `DRIVE_SHARE_EMAIL`. The group is the human-facing address; Drive API
 * traffic still authenticates as the service account (a member of that group).
 *
 * Deliberately keyed on presence, not `isUsable()`/verified: a stored-but-
 * unverified key still needs to SEE the folder before it can ever pass
 * verification, and sharing is how it gets that access. Once a district has
 * its own account, new picks stop widening the shared account's reach —
 * that reach is exactly what per-district accounts exist to shrink, so
 * sharing with both would defeat the point for districts that have already
 * moved.
 *
 * Used by the auto-share step (POST /api/drive/share-folder), by the address
 * DriveFolderSetupModal shows when auto-share fails, and by the File Storage
 * setup steps on Settings → Meeting — the last two both via
 * GET /api/admin/drive/setup/account. All three have to name the same address
 * or an admin follows instructions that can't work.
 */
export async function driveShareEmailFor(tenantId: string | null): Promise<string> {
  return (await driveShareGranteeFor(tenantId)).email;
}

/**
 * What kind of Google identity a share address is.
 *
 * Drive's `permissions.create` resolves `emailAddress` as the declared `type`
 * rather than looking it up and working the type out, so this is not a detail
 * a caller may leave at its default: a group passed as `"user"` resolves to
 * nothing at all.
 */
export type ShareGranteeType = "user" | "group";

/**
 * `driveShareEmailFor`, plus what the address IS — for the one caller that
 * grants the permission rather than printing the address.
 *
 * The kind is not derivable from the address (`{slug}@share.boarddrive.com`
 * looks like a mailbox), so it comes from which record answered: the Workspace
 * share group we created for this district, or its service account's own
 * `client_email`. `DRIVE_SHARE_EMAIL` is neither — it is whatever an operator
 * configured — so it keeps the `"user"` default and `shareFolderAsUser` retries
 * as a group if Drive says that address is no user.
 */
export async function driveShareGranteeFor(
  tenantId: string | null
): Promise<{ email: string; type: ShareGranteeType }> {
  if (tenantId) {
    const info = await getServiceAccountInfo(tenantId);
    if (info?.shareGroupEmail) return { email: info.shareGroupEmail, type: "group" };
    if (info?.clientEmail) return { email: info.clientEmail, type: "user" };
  }
  return { email: DRIVE_SHARE_EMAIL, type: "user" };
}

/**
 * The credential for SETUP-TIME work: probing a folder, testing a connection —
 * anything whose job is to establish access rather than serve traffic.
 *
 * Keyed on PRESENCE of a key, not on `isUsable`/verified, and deliberately
 * paired with `driveShareEmailFor` above, which keys on presence for exactly
 * the same reason: a stored-but-unverified key still has to SEE the folder
 * before it can ever pass verification.
 *
 * Using `credentialForTenant` here instead deadlocks a district that was set
 * up on its own account from day one, and whose Shared Drive the platform
 * account was therefore never added to:
 *
 *   1. The key can't be verified until a Drive root folder is set.
 *   2. Saving the root folder probes the folder — under the platform account,
 *      because nothing is verified yet.
 *   3. The platform account isn't a member of that drive, so the probe fails.
 *   4. The error names `driveShareEmailFor`'s answer — the district's OWN
 *      account, which is already a member — so following the instruction
 *      exactly cannot fix it. Nothing about the message points at the account
 *      that actually failed.
 *
 * The invariant that keeps this shut: the probe and the address the failure
 * names must key on the same thing. They both key on presence.
 */
export async function setupCredentialForTenant(
  tenantId: string | null
): Promise<DriveCredential> {
  if (!tenantId) return PLATFORM_DRIVE;
  const info = await getServiceAccountInfo(tenantId);
  return info?.clientEmail ? { kind: "tenant", tenantId } : PLATFORM_DRIVE;
}

/**
 * The credential for this district's Drive work.
 *
 * Falls back to the platform account when the district has no key of its own,
 * or has one that has never been proven against their Shared Drive. The
 * fallback is the whole reason this migrates safely: a half-finished switch
 * behaves exactly like today rather than 404ing every attachment.
 *
 * The narrower failure — a key that IS verified but has since been removed from
 * the drive — deliberately does not fall back. Quietly reaching for the
 * platform account there would mask a broken district setup and keep serving
 * through the very credential this work exists to retire.
 */
export async function credentialForTenant(tenantId: string): Promise<DriveCredential> {
  const info = await getServiceAccountInfo(tenantId);
  if (isUsable(info)) return { kind: "tenant", tenantId };
  if (info) {
    // Stored but unverified: traffic falls back to the platform account, and
    // for a district provisioned with its own key from the start that account
    // was never added to their Shared Drive — so every Drive call 404s on the
    // root folder. The 404 alone says "File not found" and names an id, which
    // is a long way from "this district's key is installed but unproven".
    // Verification is normally recorded automatically by the Drive upload test
    // (see markVerifiedByProof); reaching here means that never ran.
    console.warn(
      `[drive-credential] tenant ${tenantId} has an unverified key (${info.clientEmail}) — falling back to the platform account, which may not be a member of their Shared Drive. Run Test connection, or verify from /platform/tenants.`
    );
  }
  return PLATFORM_DRIVE;
}

/**
 * Is there a Drive credential this district's calls would actually use?
 *
 * Feeds `googleDriveConfigured`, which `FileUpload` and `DrivePickerUpload`
 * self-gate on. Now that every Drive call site resolves through
 * `credentialForTenant`, this answers the same question the same way: a
 * verified tenant key counts, and otherwise it falls back to the platform key
 * — exactly `credentialForTenant`'s own fallback, so this can never disagree
 * with what a Drive call would actually do.
 */
export async function driveCredentialAvailable(
  tenantId: string | null
): Promise<boolean> {
  if (tenantId) {
    const cred = await credentialForTenant(tenantId);
    if (cred.kind === "tenant") return true;
  }
  return platformDriveConfigured();
}

/**
 * Is there a platform-level Google identity at all?
 *
 * The question every "can this district still fall back to the shared account?"
 * check is really asking, and the one place that knows a configured federation
 * counts as much as a stored key. Left as separate calls, half the codebase
 * would keep testing for key material and report Drive as unconfigured on a
 * deployment that holds no keys by design.
 */
export async function platformDriveConfigured(): Promise<boolean> {
  if (platformFederationConfigured()) return true;
  return !!(await getPlatformSetting("googleServiceAccountKey"));
}
