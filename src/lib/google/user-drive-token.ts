/**
 * A Google Drive access token for a PERSON, or null.
 *
 * The distinction from `getValidAccessToken` (token.ts) is the caller, not the
 * mechanism. That function serves paths where a Google token is the whole
 * point — the Picker, "copy from Drive", auto-sharing a freshly picked folder
 * — so it throws, and the route turns the throw into an error the admin is
 * meant to act on.
 *
 * "Open in Google" is the other shape: a user's personal Drive is the
 * *fallback* destination, reached only when the district writes to hosted
 * storage or the meeting has no Drive folder. "This person has no usable
 * Google token" is then an ordinary answer the route branches on — one it has
 * to be able to give BEFORE the export, since it changes what the confirmation
 * dialog promises — not a failure. A thrown error at that point would have to
 * be caught and inspected by string, which is how a revoked consent would end
 * up reported as an outage.
 *
 * So this is the same refresh — one implementation, one in-flight dedupe lock,
 * one place that writes the new token back — with the exceptions turned into
 * null and two checks in front that the throwing version has no reason to
 * make.
 */
import { getTenantDb } from "@/lib/db/tenant-db";
import { accounts } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getValidAccessToken } from "./token";
import { DRIVE_FILE_SCOPE } from "./drive-access";

/** Per-file, not whole-Drive. Requested on first use, not at sign-in — see
 *  ./drive-access.ts. */
export { DRIVE_FILE_SCOPE };

/**
 * Could this user write to their own Drive, judged WITHOUT calling Google?
 *
 * Purely local: one row read, no token exchange. That is what makes it usable
 * from the editor's on-load lookup, which runs on every visit to the page and
 * must not spend a round trip to Google to decide what a dialog will say.
 *
 * It answers "is there anything to try", not "will it work" — a refresh token
 * Google has since had revoked still reads as usable here and fails at
 * `getUserDriveAccessToken`. The export path therefore keeps its own 409;
 * this only stops the dialog promising a destination that visibly isn't
 * configured.
 */
export async function userDriveAccountUsable(
  userId: string,
  tenantId?: string
): Promise<boolean> {
  return (await loadGoogleAccount(userId, tenantId)) !== null;
}

/**
 * Null — never a throw — when this user cannot write to their own Drive:
 *
 *  - no linked Google account (password or magic-link sign-in, or the
 *    platform admin's shadow row, which is an FK target and nothing else);
 *  - a token stored before `drive.file` was requested, which Google will
 *    refuse the upload on. Worth catching here: the stored `scope` string is
 *    the only warning available before the write fails;
 *  - an expired token with no refresh token to renew it;
 *  - a refresh that Google rejects — `invalid_grant` is consent the user has
 *    since revoked in their Google account, and the remedy is the same
 *    "connect Google" prompt as having no account at all.
 */
export async function getUserDriveAccessToken(
  userId: string,
  tenantId?: string
): Promise<string | null> {
  if (!(await userDriveAccountUsable(userId, tenantId))) return null;
  try {
    return await getValidAccessToken(userId, tenantId);
  } catch (err) {
    console.error("[user-drive-token] refresh failed:", err);
    return null;
  }
}

/** The stored google account, or null when it could not serve a Drive write. */
async function loadGoogleAccount(userId: string, tenantId?: string) {
  let account;
  try {
    const db = await getTenantDb(tenantId);
    account = await db.query.accounts.findFirst({
      where: and(eq(accounts.userId, userId), eq(accounts.provider, "google")),
    });
  } catch (err) {
    console.error("[user-drive-token] account lookup failed:", err);
    return null;
  }

  if (!account?.access_token) return null;
  if (!(account.scope ?? "").split(/\s+/).includes(DRIVE_FILE_SCOPE)) return null;

  const stillValid =
    account.expires_at != null && account.expires_at > Math.floor(Date.now() / 1000) + 60;
  if (!stillValid && !account.refresh_token) return null;

  return account;
}
