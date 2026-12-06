/**
 * "Platform Admin" — the account-dropdown affordance for the operator whose
 * district account and PLATFORM_ADMIN_EMAIL are the same address.
 *
 * That collision is real: a district SUPERUSER can hold the platform admin's
 * email and still be signed in as a tenant user (credentials against a
 * secondary address, a magic link, or simply a deployment with no
 * PLATFORM_ADMIN_PASSWORD_HASH, where the credentials provider falls through
 * to the tenant lookup). Their session is then an ordinary SUPERUSER one, and
 * nothing in the district UI leads to /platform.
 *
 * **This does not elevate a session.** It decides whether to OFFER a
 * re-authentication, and which door to draw — nothing more. The email match is
 * a UI hint, never a grant: `users.email` lives in the tenant database, where a
 * district SUPERUSER controls it, so treating a matching address as proof of
 * platform identity would hand the whole fleet to any district admin who knows
 * the operator's address. The identity still has to come from Google (which
 * verifies the address) or from PLATFORM_ADMIN_PASSWORD_HASH (which lives in
 * env, out of every tenant's reach) — exactly what the platform login door
 * asks for, and the same rate-limited `authorize()` path.
 *
 * It also deliberately does not reveal PLATFORM_LOGIN_PATH: that path is
 * obscure on purpose (see platform-login.ts — nothing in the app may link to
 * it), so the switch re-authenticates in place instead of linking to the door.
 */
import { platformAdminEmail } from "./platform-admin";
import { platformAdminPasswordConfigured } from "./platform-admin-password";
import { getPlatformSettings } from "./settings";
import type { Role } from "./types";

/**
 * What the dropdown entry should do.
 *
 * `google` / `password` mirror the platform login page: a real sign-in, for a
 * district session that only shares an address with the platform admin.
 *
 * `return` is the cheap case — the operator IS the platform admin underneath,
 * working in their district through the "Open" action's impersonation overlay.
 * Dropping the overlay is all that's needed, so the entry is one click with no
 * dialog. That is not a privilege decision either: ending an impersonation is
 * allowed for anyone holding one, and what it reverts to is the real session
 * the impersonation cookie is HMAC-bound to.
 */
export type PlatformSwitchMethod = "google" | "password" | "return";

/**
 * Resolve the switch offer for the current session, or null for "don't show it".
 *
 * Returns null — the overwhelmingly common case — before reading any setting,
 * so ordinary sessions pay nothing for this.
 */
export async function resolvePlatformSwitch({
  email,
  role,
  impersonatorEmail,
}: {
  /** The signed-in user's email, as the session reports it. */
  email: string | null | undefined;
  /** Their role in the current session. */
  role: Role | null | undefined;
  /** The real operator's address while an impersonation overlay is active. */
  impersonatorEmail?: string | null;
}): Promise<PlatformSwitchMethod | null> {
  // Already there: /platform is reachable from the settings sub-nav, and the
  // switch would be an invitation to re-authenticate as who they already are.
  if (role === "PLATFORM_ADMIN") return null;

  const adminEmail = platformAdminEmail();
  if (!adminEmail) return null;
  if (!email || email.toLowerCase().trim() !== adminEmail) return null;

  if (impersonatorEmail) {
    // An overlay is running. It is the platform admin working in their own
    // district only when BOTH identities are the platform address — the
    // "Open" action's self case, which carries no banner precisely because
    // this entry replaces it. Any other overlay (a platform admin as someone
    // else, a superuser as a staff member) keeps its banner and its own way
    // out, so the entry stays absent for those.
    return impersonatorEmail.toLowerCase().trim() === adminEmail ? "return" : null;
  }

  // Same order as the platform login form: Google when the platform has an
  // OAuth client, otherwise the env password. Neither configured means there
  // is no door to offer, so draw nothing rather than a dead button.
  const settings = await getPlatformSettings(["googleClientId", "googleClientSecret"]);
  if (settings.googleClientId && settings.googleClientSecret) return "google";
  return platformAdminPasswordConfigured() ? "password" : null;
}
