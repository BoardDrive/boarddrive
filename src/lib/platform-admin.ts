/**
 * Platform-admin identity constants. Dependency-free so provisioning code and
 * scripts can import them without dragging in the NextAuth stack (auth.ts).
 *
 * The platform admin is env-only (PLATFORM_ADMIN_EMAIL +
 * PLATFORM_ADMIN_PASSWORD_HASH) — no DB row anywhere. The two constants below
 * exist for the one thing env-only identity can't do: be an FK target.
 */
import type { Role } from "./types";

/**
 * Stable pseudo-id for the env-defined platform admin. A real UUID so it can
 * flow through code paths typed for user ids; each tenant DB gets a shadow
 * user row with this id (seeded at provisioning, lazily backfilled by
 * api-auth.ts) so FK columns like agendaItems.createdBy have a row to
 * reference when the platform admin writes inside a tenant.
 */
export const PLATFORM_ADMIN_USER_ID = "a0000000-0000-4000-8000-00000000ad01";

/**
 * True when `id` names the shadow row. `users.id` is a Postgres `uuid`, whose
 * input parser accepts many spellings of the same value — upper case, `{…}`
 * braces, no hyphens, or a hyphen after any group of four digits — so a plain
 * `===` against the canonical constant is bypassable. Compare hex digits only:
 * anything Postgres would read as this uuid reduces to the same 32 digits, and
 * a string it would reject anyway can only fail the guard closed.
 * Use this for every id taken from a URL or a request body.
 */
const SHADOW_ID_HEX = PLATFORM_ADMIN_USER_ID.replace(/-/g, "");
export function isPlatformAdminShadowId(id: string): boolean {
  return id.toLowerCase().replace(/[^0-9a-f]/g, "") === SHADOW_ID_HEX;
}

/**
 * Sentinel address for the shadow row — never the real PLATFORM_ADMIN_EMAIL:
 * `.invalid` can't complete an OAuth flow (so the row can't be signed into),
 * doesn't reveal the admin's identity to tenant admins, and can't collide
 * with a real user's email.
 */
export const PLATFORM_ADMIN_SHADOW_EMAIL = "platform-admin@boarddrive.invalid";

export function platformAdminEmail(): string | null {
  return process.env.PLATFORM_ADMIN_EMAIL?.toLowerCase().trim() || null;
}

/**
 * The address Google verified for this sign-in, lowercased — or null when
 * Google did not mark it verified (`email_verified` must be literally true).
 *
 * Read from the OAuth `profile` in the `signIn` callback, because that is the
 * only place the address Google vouched for is still in hand. By the time
 * `jwt` runs, Auth.js has swapped `user` for the DATABASE row it linked the
 * Google account to — and since a member may sign in with their
 * `secondaryEmail`, that row's `email` can be a different, tenant-controlled
 * address. Signup already required `email_verified` (signup/google-oauth.ts);
 * sign-in now does too.
 */
export function verifiedGoogleEmail(profile: unknown): string | null {
  if (!profile || typeof profile !== "object") return null;
  const p = profile as { email?: unknown; email_verified?: unknown };
  if (p.email_verified !== true || typeof p.email !== "string") return null;
  return p.email.toLowerCase().trim() || null;
}

/**
 * Did Google itself vouch for PLATFORM_ADMIN_EMAIL on this sign-in?
 *
 * Deliberately has no parameter for the user row's address. Deciding from
 * `user.email` in `jwt` was a fleet takeover: a district SUPERUSER (anyone, via
 * self-serve signup) could create a member row with `email` =
 * PLATFORM_ADMIN_EMAIL and `secondaryEmail` = their own Gmail, sign in with
 * that Gmail, and be handed PLATFORM_ADMIN — Auth.js resolved the Gmail to the
 * row by its secondary address, and the row's primary address then read as
 * the platform admin's.
 */
export function googleSignInIsPlatformAdmin(args: {
  provider: string | undefined;
  verifiedGoogleEmail: string | null;
  adminEmail: string | null;
}): boolean {
  return (
    args.provider === "google" &&
    !!args.adminEmail &&
    !!args.verifiedGoogleEmail &&
    args.verifiedGoogleEmail === args.adminEmail
  );
}

/**
 * Read a tenant role out of the database, refusing to believe PLATFORM_ADMIN.
 *
 * Platform admin is defined ONLY by PLATFORM_ADMIN_EMAIL + the password hash in
 * env — never a row anywhere — and `requireRole` treats it as passing every
 * check. The tenant `users.role` enum can nonetheless hold the value, so a bad
 * seed, a restored backup, a data import, or one line of raw SQL would hand that
 * user the whole fleet. The application's own write paths already exclude it
 * (`VALID_ROLES` / the members routes' assignable set); this closes the read
 * side, so the column cannot grant platform admin in either direction.
 */
/**
 * Does a sign-in produce the env-defined platform admin, or the district
 * member at whose door it arrived?
 *
 * One operator can be both: a district SUPERUSER whose `users.email` is also
 * PLATFORM_ADMIN_EMAIL, signing in to both with one Google account. Deciding
 * from the address alone gave them PLATFORM_ADMIN wherever they signed in —
 * including their own district's login page, from which the proxy then bounced
 * them to /platform/tenants on every protected page. The door is the better
 * signal, and `districtMemberId` is what carries it: the auth layer resolves it
 * only when a login tenant is bound (the proxy sets bd-login-tenant on
 * /{slug}/login and clears it on the platform path) and only from a row that
 * existed BEFORE this sign-in.
 *
 * A district row can only ever hand back a district session — never the fleet.
 * `users.email` is tenant-controlled, so the reverse (a matching address
 * granting PLATFORM_ADMIN) would be the escalation; nothing here does that, and
 * `tenantRoleFromDb` above closes the other half of it.
 */
export function resolvesToPlatformAdmin({
  providerUserIsPlatformAdmin,
  googleEmailIsPlatformAdmin,
  districtMemberId,
}: {
  /** Credentials `authorize()` answered with the env-defined identity. */
  providerUserIsPlatformAdmin: boolean;
  /** Google returned PLATFORM_ADMIN_EMAIL for this sign-in. */
  googleEmailIsPlatformAdmin: boolean;
  /** Pre-existing member row for that address at the door used, if any. */
  districtMemberId: string | null;
}): boolean {
  if (districtMemberId) return false;
  return providerUserIsPlatformAdmin || googleEmailIsPlatformAdmin;
}

/** What the sign-in learned about the platform address at a district's door. */
export type DistrictDoorLookup =
  /** The district has a member row for the address. */
  | "member"
  /** The district was read and has no such row. */
  | "not_member"
  /** The district could not be read: database error, cold or rate-limited
   * compute, or a suspended district. */
  | "unavailable";

/**
 * Which identity the platform address gets when it signs in, by door.
 *
 * - No district bound (the platform door): the platform admin.
 * - A district door where they are a member: that member, always. Credentials
 *   with the wrong district password are refused, not retried as the
 *   platform password.
 * - A district door where the district could not be read: refused, so the
 *   person can try again. This used to fall back to PLATFORM_ADMIN, which is
 *   how a cold district database turned "sign in to my district" into a
 *   45-day platform session that every district page then bounced to /platform.
 * - A district door where they are not a member: the platform admin, as before
 *   (an operator with no row there has no district session to give).
 *
 * Like `resolvesToPlatformAdmin`, this only narrows: no lookup result turns a
 * district sign-in that would not have been PLATFORM_ADMIN into one.
 */
export function platformAddressAtDoor(args: {
  districtBound: boolean;
  lookup: DistrictDoorLookup;
}): "platform" | "district" | "deny" {
  if (!args.districtBound) return "platform";
  if (args.lookup === "member") return "district";
  if (args.lookup === "unavailable") return "deny";
  return "platform";
}

export function tenantRoleFromDb(role: unknown, fallback: Role): Role {
  if (typeof role !== "string" || role === "PLATFORM_ADMIN") return fallback;
  return role as Role;
}
