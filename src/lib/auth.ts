/**
 * NextAuth configuration for BoardDrive Agenda (database-per-tenant).
 *
 * Users live inside each tenant's own database, so the whole auth stack is
 * tenant-scoped: the lazy NextAuth initializer resolves the login tenant from
 * the request (see src/lib/auth-tenant.ts), wires the Drizzle adapter to that
 * tenant's database, and stamps tenantId/tenantSlug/role into the JWT.
 *
 * Providers:
 *   1. Google OAuth — SSO for pre-registered users (must exist in the tenant's
 *      `users` table). ONE Google client for all tenants; the tenant is carried
 *      by the `bd-login-tenant` cookie, not the OAuth round trip. Also used
 *      for PLATFORM ADMIN on unslugged /login when the Google account email
 *      matches PLATFORM_ADMIN_EMAIL (no tenant / no DB row) — but only where
 *      no login tenant is bound: one address can be both, and the door
 *      decides (see districtMemberForPlatformAdmin).
 *   2. Email magic links — admin-initiated (Settings → Users) by default;
 *      a tenant may additionally opt in to self-service requests from its own
 *      login page (`selfServiceMagicLinkEnabled` in features.ts). Both paths
 *      redeem through the same `/api/auth/callback/resend`; only the request
 *      side (`verificationRequest: true` in the `signIn` callback) is gated.
 *      The provider id is still "resend" whichever service sends the mail
 *      (src/lib/email/send.ts picks it): the id is in every link already
 *      sitting in an inbox, so it is a legacy name, not a vendor.
 *   3. Credentials — tenant users (bcrypt against the tenant DB), plus the
 *      PLATFORM ADMIN: defined purely by PLATFORM_ADMIN_EMAIL +
 *      PLATFORM_ADMIN_PASSWORD_HASH env vars, no DB row anywhere.
 *
 * JWT strategy (no server-side sessions). The JWT callback re-reads the user
 * from their tenant DB (throttled to once per ROLE_REFRESH_TTL_MS) so role
 * changes take effect without sign-out.
 */
import NextAuth from "next-auth";
import { connection } from "next/server";
import Google from "next-auth/providers/google";
import Resend from "next-auth/providers/resend";
import Credentials from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import type { Adapter } from "@auth/core/adapters";
import { getTenantDb, type TenantDatabase } from "./db/tenant-db";
import { tenantMemberByEmail, withMemberEmailLookup } from "./auth-member-lookup";
import { users, accounts, sessions, verificationTokens, loginHistory } from "./db/schema";
import { eq, and, or } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { platformAdminPasswordConfigured, verifyPlatformAdminPassword } from "./platform-admin-password";
import type { Role } from "./types";
import { getPlatformSettings } from "./settings";
import { googleAvatarUrl } from "./google-avatar";
import {
  readImpersonationCookie,
  decodeImpersonationCookie,
  clearImpersonationCookie,
} from "./impersonation";
import { resolveLoginTenantSlug, LOGIN_TENANT_COOKIE, SLUG_RE } from "./auth-tenant";
import { getTenantBySlug, getTenantById, type Tenant } from "./tenant";
import { tenantRegistration } from "./auth-tenant-registration";
import {
  isLoginLocked,
  recordLoginFailure,
  clearLoginFailures,
  loginRateLimitKey,
  clientIpFromHeaders,
} from "./login-rate-limit";
import { ROLE_REFRESH_TTL_MS } from "./constants";
import { featureEnabled } from "./features-server";
import { DRIVE_FILE_SCOPE } from "./google/drive-access";
import { EMAIL_SETTING_KEYS, resolveEmailConfig, sendEmail } from "./email/send";
import { withResendDefaultFrom } from "./email/resend-sender";
import { signInLinkEmail } from "./email/sign-in-link";
import { isLoggedSignInRefusal, logAuthEvent } from "./auth-log";
import { decideSignInLinkSend } from "./magic-link-send-policy";
import { sanitizeLogArg } from "./log-safe";
import {
  consumeSignupHandoff,
  handoffFromRequest,
  parseSignupHandoff,
} from "./signup/handoff";
import { SIGNUP_HANDOFF_PROVIDER } from "./signup/handoff-provider";
import { singleNeonProjectMode } from "./db/single-project";
import { sessionPredatesPasswordChange } from "./passwords";

interface ImpersonationToken {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: Role;
  tenantId: string | null;
  tenantSlug: string | null;
  returnPath: string;
}

export { PLATFORM_ADMIN_USER_ID, platformAdminEmail } from "./platform-admin";
import {
  PLATFORM_ADMIN_USER_ID,
  googleSignInIsPlatformAdmin,
  platformAddressAtDoor,
  platformAdminEmail,
  resolvesToPlatformAdmin,
  type DistrictDoorLookup,
  tenantRoleFromDb,
  verifiedGoogleEmail,
} from "./platform-admin";

/** Work factor for password hashing — matches user creation and seeding. */
const BCRYPT_COST = 12;

/**
 * A throwaway hash to compare against when no user (or no password) matched.
 *
 * bcrypt is deliberately slow, which makes "did I skip it?" observable: a miss
 * that returned immediately marked an address as unregistered, while a hit
 * took hundreds of milliseconds. That let anyone enumerate a district's roster
 * — board members, staff — one address at a time, without guessing a password.
 *
 * Derived at import rather than hardcoded so it always tracks BCRYPT_COST, and
 * warmed on the first /api/auth request so the first miss of a process doesn't
 * pay for the hash on top of the compare. The plaintext is random and
 * discarded: nothing can match this hash.
 *
 * The warm-up is NOT at module load. bcryptjs is pure JS, so cost 12 is ~4k
 * rounds of real CPU on the one vCPU the function has; scheduling it eagerly
 * meant every cold start of every isolate — the proxy included, which never
 * checks a password — burned that alongside the request it was trying to
 * serve. Tying it to /api/auth keeps the anti-enumeration property (the first
 * credentials miss still finds it warm) and takes it off the page-load path.
 */
let dummyPasswordHash: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHash) {
    dummyPasswordHash = bcrypt.hash(crypto.randomUUID() + crypto.randomUUID(), BCRYPT_COST);
  }
  return dummyPasswordHash;
}
function warmDummyPasswordHash(): void {
  void getDummyPasswordHash().catch(() => {
    // A failure here just means the next miss re-derives it; never fatal.
    dummyPasswordHash = null;
  });
}

/**
 * Dev-only auth bypass: when DEV_BYPASS_AUTH=true, the login page shows a
 * one-click button that signs in as the env-defined platform admin without
 * the password. Hard-gated so it can never activate in a deployed
 * environment — NODE_ENV must not be production AND we must not be on Vercel.
 */
export function devBypassEnabled(): boolean {
  return (
    process.env.DEV_BYPASS_AUTH === "true" &&
    process.env.NODE_ENV === "development" &&
    !process.env.VERCEL
  );
}

/**
 * Password sign-in on a district's own login page (PASSWORD_LOGIN_ENABLED=true).
 *
 * Off by default: the hosted product signs people in with Google or an emailed
 * link. A district running its own copy often has neither set up on day one,
 * and the Credentials provider already checks a member's bcrypt password
 * against that district's `users` row (with the login throttle), so this only
 * decides whether the form is drawn. It authenticates no one the provider
 * would not — a person with no password hash cannot sign in with it.
 */
export function passwordLoginEnabled(): boolean {
  const flag = process.env.PASSWORD_LOGIN_ENABLED;
  if (flag === "true") return true;
  if (flag === "false") return false;
  // A self-hosted single-project install (the Deploy button) starts with no
  // Google client and no mail server: passwords are its only door until one
  // is set up, so they are on unless switched off explicitly.
  return singleNeonProjectMode();
}

// Auto-derive AUTH_URL from the hosting platform's domain if not explicitly
// configured. This allows the app to boot on Vercel with only DATABASE_URL +
// AUTH_SECRET set. Anywhere else, set AUTH_URL explicitly.
//
// On Vercel previews, prefer the per-branch URL over VERCEL_PROJECT_PRODUCTION_URL
// (which is set on every deploy, including previews) so OAuth callbacks land on
// the originating preview host instead of production.
if (!process.env.AUTH_URL) {
  if (process.env.VERCEL_ENV === "preview") {
    const previewHost = process.env.VERCEL_BRANCH_URL ?? process.env.VERCEL_URL;
    if (previewHost) process.env.AUTH_URL = `https://${previewHost}`;
  } else if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    process.env.AUTH_URL = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  } else if (process.env.VERCEL_URL) {
    process.env.AUTH_URL = `https://${process.env.VERCEL_URL}`;
  }
}

async function openTenantDb(tenantRef: string): Promise<TenantDatabase | null> {
  try {
    return await getTenantDb(tenantRef);
  } catch (err) {
    console.error("[auth] could not open tenant DB:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Persist the Google profile photo onto the district's own `users` row.
 *
 * Auth.js only ever writes name/image through the adapter's `createUser`, and
 * `createUser` never runs here: self-service signup is disabled, so the signIn
 * callback below refuses anyone who is not already a member, and a member is
 * always resolved by getUserByEmail (primary or secondary address — see
 * withMemberEmailLookup) → linkAccount — a path that links the
 * account and leaves the profile columns untouched. So `users.image` stayed
 * NULL for every district user, the jwt callback's `dbUser.image ?? ...` sync
 * had nothing to sync, and every avatar in the app fell back to an initial.
 *
 * Called from the signIn CALLBACK rather than the signIn EVENT on purpose:
 * the callback runs before handleLoginOrRegister, so the row this writes is
 * the row the adapter reads back, and the session minted by this very request
 * already carries the photo. The event runs after the JWT is encoded, which
 * would leave the avatar blank until the next role refresh.
 *
 * Non-fatal: a failed write must never cost someone their sign-in.
 */
async function persistGoogleAvatar(
  db: TenantDatabase,
  userId: string,
  imageUrl: string | null | undefined,
  current: string | null
): Promise<void> {
  if (!imageUrl || imageUrl === current) return;
  try {
    await db.update(users).set({ image: imageUrl }).where(eq(users.id, userId));
  } catch (err) {
    console.error("[auth.signIn] could not store Google avatar:", err);
  }
}

/**
 * Verify a district password for an address that is ALSO PLATFORM_ADMIN_EMAIL.
 *
 * Only the credentials path's platform-admin branch uses this, to answer "did
 * they type their district password at their district's door?" before falling
 * through to PLATFORM_ADMIN_PASSWORD_HASH. It deliberately does NOT carry the
 * main tenant path's anti-enumeration machinery (dummy hash, failure
 * recording): the address here is the platform admin's own, already known to
 * exist, and a miss is not the end of the attempt — the platform compare runs
 * next and owns the throttling for it.
 */
/**
 * The platform address's password at a district's door: whether the district
 * has a member row for it, and that member when the password is theirs. A
 * district that cannot be read is "unavailable", never "not a member" — the
 * difference decides between refusing and handing out the platform session
 * (`platformAddressAtDoor`).
 */
async function districtPasswordAtDoor(
  slug: string,
  email: string,
  password: string
): Promise<{
  lookup: DistrictDoorLookup;
  user: {
    id: string;
    email: string;
    name: string | null;
    image: string | null;
    tenantId: string;
    tenantSlug: string;
  } | null;
}> {
  try {
    const tenant = await getTenantBySlug(slug.toLowerCase());
    if (!tenant) return { lookup: "not_member", user: null };
    if (tenant.status === "SUSPENDED") return { lookup: "unavailable", user: null };
    const db = await openTenantDb(tenant.id);
    if (!db) return { lookup: "unavailable", user: null };
    const row = await db.query.users.findFirst({
      where: or(eq(users.email, email), eq(users.secondaryEmail, email)),
    });
    if (!row) return { lookup: "not_member", user: null };
    const matches = !!row.passwordHash && (await bcrypt.compare(password, row.passwordHash));
    return {
      lookup: "member",
      user: matches
        ? {
            id: row.id,
            email: row.email,
            name: row.name,
            image: row.image,
            tenantId: tenant.id,
            tenantSlug: tenant.slug,
          }
        : null,
    };
  } catch (err) {
    console.error("[auth] district lookup at login failed:", err instanceof Error ? err.message : err);
    return { lookup: "unavailable", user: null };
  }
}

/**
 * Satisfies Auth.js MissingAdapter when Resend is configured platform-wide
 * but this request has no login tenant — the platform admin's Google sign-in,
 * or a credentials attempt.
 *
 * Auth.js's OAuth flow (`handleLoginOrRegister`) always resolves a canonical
 * user through the adapter — getUserByAccount → getUserByEmail → createUser →
 * linkAccount — regardless of the "jwt" session strategy. It runs right AFTER
 * the `signIn` callback returns true (handleAuthorized first, then
 * handleLoginOrRegister — @auth/core lib/actions/callback), which is why
 * districtMemberForPlatformAdmin is resolved in `signIn` and not in `jwt`:
 * only there is the district's users table still free of any row this very
 * sign-in is about to create. So for the platform admin's Google sign-in
 * (no login tenant, hence this stub), createUser/linkAccount are NOT dead
 * code to guard with a throw — they run on every such attempt. They used to
 * throw here on the assumption that nothing should touch a "no tenant"
 * adapter, which broke platform-admin Google login outright. Every method
 * below is a virtual no-op: nothing is ever persisted, and the resulting user
 * object only carries the email/name/image Google already returned, which is
 * all the `signIn`/`jwt` callbacks that run next need to recognize (or
 * reject) the platform admin. Credentials sign-in never touches any of this —
 * `authorize()` returns a user directly without adapter involvement.
 */
function authJsAdapterStub(): Adapter {
  const nope = (name: string) => async () => {
    throw new Error(`[auth] stub adapter: ${name} must not run without a tenant`);
  };
  return {
    createUser: (async (user) => ({ ...user, id: user.id || crypto.randomUUID() })) as Adapter["createUser"],
    getUser: async () => null,
    getUserByEmail: async () => null,
    getUserByAccount: async () => null,
    updateUser: (async (user) => user) as Adapter["updateUser"],
    deleteUser: nope("deleteUser") as Adapter["deleteUser"],
    linkAccount: (async () => undefined) as Adapter["linkAccount"],
    unlinkAccount: nope("unlinkAccount") as Adapter["unlinkAccount"],
    createSession: nope("createSession") as Adapter["createSession"],
    getSessionAndUser: async () => null,
    updateSession: nope("updateSession") as Adapter["updateSession"],
    deleteSession: nope("deleteSession") as Adapter["deleteSession"],
    createVerificationToken: nope("createVerificationToken") as Adapter["createVerificationToken"],
    useVerificationToken: async () => null,
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth(async (req) => {
  // Request time only. With Cache Components, Next prerenders pages ahead of
  // the request (and again at request time for prefetches), and Auth.js mints
  // a CSRF token (crypto.getRandomValues) and reads clocks, which a prerender
  // refuses. A session is per-request by definition, so nothing is lost by
  // waiting: in a prerender this postpones, in a request it resolves at once.
  await connection();
  // ONE control-DB round trip for all the provider keys.
  //
  // This factory re-runs on every `auth()` call — the proxy, the root layout,
  // and every getAuthUser() — so on a cold settings cache the four keys used
  // to be four SERIAL Neon round trips sitting in front of the first byte of
  // every page. See getPlatformSettings() in src/lib/settings.ts.
  const providerSettings = await getPlatformSettings([
    "googleClientId",
    "googleClientSecret",
    ...EMAIL_SETTING_KEYS,
  ]);
  const clientId = providerSettings.googleClientId ?? "";
  const clientSecret = providerSettings.googleClientSecret ?? "";
  const googleConfigured = !!(clientId && clientSecret);
  // When set, route Google's OAuth callback through a stable production URL.
  // Must be set on BOTH production and preview environments (production needs
  // it to recognize itself as the proxy and forward back to the originating
  // preview). AUTH_SECRET must match across environments. Register
  // `${AUTH_REDIRECT_PROXY_URL}/callback/google` in Google Cloud Console.
  const redirectProxyUrl = process.env.AUTH_REDIRECT_PROXY_URL;
  // A blank sender with Resend selected comes from Resend's verified domain
  // (cached per instance, so this is not a Resend call per request).
  const emailConfig = resolveEmailConfig(await withResendDefaultFrom(providerSettings));
  const emailConfigured = emailConfig !== null;

  // Which tenant is this sign-in for? (cookie set by the proxy on
  // /{slug}/login, or the callbackUrl slug). Only resolved on /api/auth/*:
  // the adapter is only exercised during sign-in flows, and the
  // bd-login-tenant cookie rides every request from that browser for 15
  // minutes — ordinary page/API traffic must not pay for a tenant lookup and
  // adapter construction. Sign-in without a resolvable tenant fails closed.
  //
  // Server actions call this config with req=undefined; still honor the
  // login-tenant cookie so district magic-link/OAuth keep a tenant DB.
  let isAuthRoute = false;
  if (req) {
    try {
      isAuthRoute = new URL(req.url).pathname.includes("/api/auth");
    } catch {
      // malformed URL — treat as non-auth traffic
    }
  }
  // Only the credentials path needs the throwaway hash; warm it as soon as we
  // know this is an auth request, not on every cold start (see above).
  if (isAuthRoute) warmDummyPasswordHash();
  let loginSlug = isAuthRoute ? resolveLoginTenantSlug(req) : null;
  if (!req && !loginSlug) {
    try {
      const { cookies } = await import("next/headers");
      const raw = (await cookies()).get(LOGIN_TENANT_COOKIE)?.value;
      const slug = raw?.toLowerCase();
      if (slug && SLUG_RE.test(slug)) loginSlug = slug;
    } catch {
      // cookies() unavailable outside a request scope
    }
  }
  const loginTenant: Tenant | null = loginSlug ? await getTenantBySlug(loginSlug) : null;
  const loginDb =
    loginTenant && loginTenant.status !== "SUSPENDED"
      ? await openTenantDb(loginTenant.id)
      : null;

  /**
   * The login tenant's own member row for PLATFORM_ADMIN_EMAIL, when this
   * sign-in came through that district's door (`signIn` → `jwt`, same request,
   * same config closure).
   *
   * One operator can be both a district SUPERUSER and the platform admin on a
   * single Google account, and the two identities used to be decided by the
   * address alone — so knocking on a district's door handed back a
   * PLATFORM_ADMIN session, which the proxy then bounced off every protected
   * district page to /platform/tenants. The door is the better signal: the
   * proxy sets bd-login-tenant on /{slug}/login and CLEARS it on the platform
   * path, so a resolved login tenant means they asked for that district.
   *
   * Resolved in `signIn` rather than `jwt` because Auth.js runs the signIn
   * callback BEFORE handleLoginOrRegister (see @auth/core
   * lib/actions/callback): by the time `jwt` sees a user, the adapter may have
   * just created a row in the district DB for this very attempt, and a row this
   * sign-in created must never be read back as pre-existing membership.
   */
  let districtMemberForPlatformAdmin: string | null = null;

  /**
   * The address Google verified for this sign-in, captured in `signIn` from
   * the OAuth profile. It is the ONLY input to "is this the platform admin?"
   * (googleSignInIsPlatformAdmin). `user.email` is not: in `jwt`, `user` is the
   * database row Auth.js linked the Google account to — reachable by its
   * `secondaryEmail` — so its `email` is tenant-controlled and may be any
   * address, PLATFORM_ADMIN_EMAIL included.
   */
  let googleVerifiedAddress: string | null = null;

  // Auth.js assertConfig keeps module-level `hasEmail` that sticks `true`
  // after ANY request on this isolate registers an email provider.
  // A later platform-admin credentials request (no tenant → no email
  // provider → no adapter) then throws MissingAdapter even though this config
  // has no email provider. Workaround: whenever email is configured platform-wide, always
  // attach an adapter — tenant DB for district login, otherwise a no-op stub
  // (never called; signIn still fails closed without a tenant).
  const baseAdapter = loginDb
    ? withMemberEmailLookup(
        DrizzleAdapter(loginDb, {
          usersTable: users,
          accountsTable: accounts,
          sessionsTable: sessions,
          verificationTokensTable: verificationTokens,
        }),
        tenantMemberByEmail(loginDb)
      )
    : emailConfigured
      ? authJsAdapterStub()
      : undefined;

  // Auth.js throws `Verification` without saying why (the cause it builds is
  // dropped by AuthError), so remember what the token lookup found and let
  // logger.error name the reason. Holds booleans only, never the token.
  let tokenLookup: { hasInvite: boolean; expired: boolean; mismatch: boolean } | null = null;
  const adapter: Adapter | undefined =
    baseAdapter?.useVerificationToken
      ? {
          ...baseAdapter,
          async useVerificationToken(params) {
            const invite = await baseAdapter.useVerificationToken!(params);
            tokenLookup = {
              hasInvite: !!invite,
              expired: !!invite && invite.expires.valueOf() < Date.now(),
              mismatch: !!invite && !!params.identifier && invite.identifier !== params.identifier,
            };
            return invite;
          },
        }
      : baseAdapter;

  return {
    ...(adapter ? { adapter } : {}),
    session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 45 },
    logger: {
      error(error) {
        const err = error as Error & { type?: string; cause?: { err?: Error } };
        const cause = err.cause;
        if (err.type === "Verification") {
          let claimedEmail: string | null = null;
          try {
            claimedEmail = req ? new URL(req.url).searchParams.get("email") : null;
          } catch {
            // malformed URL — log without it
          }
          const reason = !tokenLookup
            ? "missing_token"
            : tokenLookup.mismatch
              ? "email_mismatch"
              : tokenLookup.expired
                ? "expired"
                : "not_found_or_used";
          logAuthEvent({
            event: "login",
            outcome: "failure",
            reason,
            provider: "resend",
            tenant: loginTenant?.slug ?? null,
            claimedEmail,
          }, "warn");
          return;
        }
        if (
          err.type === "CallbackRouteError" &&
          cause?.err?.message?.startsWith("Missing token")
        ) {
          logAuthEvent({
            event: "login",
            outcome: "failure",
            reason: "missing_token",
            provider: "resend",
            tenant: loginTenant?.slug ?? null,
          }, "warn");
          return;
        }
        // signIn returned false: deny() already logged the refusal and its
        // reason as a `denied` warning. A refusal is not a fault.
        if (isLoggedSignInRefusal(err)) return;
        // Everything else: Auth.js's default error output.
        console.error(`[auth][error] ${err.type ?? err.name}: ${err.message}`);
        // A bare stack starts with the error's message, which for a failed
        // query lists the bound values; sanitizeLogArg summarises that case.
        if (cause?.err) {
          const c = sanitizeLogArg(cause.err);
          console.error("[auth][cause]:", typeof c === "string" ? c : cause.err.stack);
        } else if (err.stack) console.error(err.stack);
      },
    },
    // Prefer our login pages over Auth.js built-ins (avoids /api/auth/signin/email).
    pages: {
      signIn: "/login",
      error: "/login",
      verifyRequest: "/login/check-email",
    },
    providers: [
      ...(googleConfigured
        ? [
            Google({
              clientId,
              clientSecret,
              allowDangerousEmailAccountLinking: true,
              ...(redirectProxyUrl ? { redirectProxyUrl } : {}),
              authorization: {
                params: {
                  // Identity only. The Drive scope is asked for the first time
                  // someone uses their own Drive (GET /api/google/connect-drive),
                  // so signing in never shows a Drive consent screen.
                  // include_granted_scopes keeps an existing Drive grant on the
                  // token this sign-in returns, so it can't narrow what's stored.
                  scope: "openid email profile",
                  include_granted_scopes: "true",
                  prompt: "select_account",
                  ...(redirectProxyUrl ? { redirect_uri: `${redirectProxyUrl}/callback/google` } : {}),
                },
              },
            }),
          ]
        : []),
      // Magic link is tenant-scoped — only register it when we have a
      // tenant DB. The stub adapter above exists solely so Auth.js
      // assertConfig doesn't throw MissingAdapter on warm isolates.
      //
      // maxAge governs only the token this provider itself mints — i.e. the
      // self-service "Email me a sign-in link" request on /login
      // (selfServiceMagicLinkEnabled). Admin-sent links are a separate code
      // path (src/ee/auth/send-magic-link.ts) with their own per-district
      // magicLinkLifetimeHours setting and are not affected by this value.
      //
      // Auth.js's Resend provider is used only for its shape and its
      // "resend" id; sendVerificationRequest is replaced so the mail goes out
      // through whichever service `emailProvider` selects.
      ...(emailConfig && loginDb
        ? [
            Resend({
              from: emailConfig.from,
              maxAge: 60 * 60, // 1 hour
              async sendVerificationRequest({ identifier, url, theme }) {
                // Auth.js has already told the caller "check your email" — the
                // signIn callback answers the same for members and non-members,
                // so this is where mail is decided, privately. A non-member or
                // a caller over the limit gets no email and no signal
                // (magic-link-send-policy.ts).
                let ip = "unknown";
                try {
                  ip = req
                    ? clientIpFromHeaders(req.headers)
                    : clientIpFromHeaders(await (await import("next/headers")).headers());
                } catch {
                  // Outside a request scope: leave the shared "unknown" bucket.
                }
                const decision = await decideSignInLinkSend({
                  ip,
                  identifier,
                  isMember: async (address) =>
                    !!(await loginDb.query.users.findFirst({
                      where: or(eq(users.email, address), eq(users.secondaryEmail, address)),
                      columns: { id: true },
                    })),
                });
                if (!decision.send) {
                  logAuthEvent({
                    event: "magic_link_self_send",
                    outcome: "denied",
                    reason: decision.reason,
                    provider: "resend",
                    tenant: loginTenant?.slug ?? null,
                    claimedEmail: identifier,
                  });
                  return;
                }
                await sendEmail(signInLinkEmail(identifier, url, theme?.brandColor), emailConfig);
              },
            }),
          ]
        : []),
      // The end of self-serve signup (src/lib/signup/handoff.ts). Signup has
      // already verified this person with Google and created their district;
      // this trades the one-time handoff POST /api/signup/finish minted for a
      // session, instead of sending them through Google's account chooser a
      // second time. The tenant comes from the handoff, not the login cookie,
      // and the row must be the SUPERUSER the handoff was minted for.
      Credentials({
        id: SIGNUP_HANDOFF_PROVIDER,
        name: "Signup handoff",
        credentials: {},
        async authorize(_credentials, request) {
          const handoff = parseSignupHandoff(handoffFromRequest(request ?? req));
          if (!handoff) return null;
          const tenant = await getTenantBySlug(handoff.slug);
          if (!tenant || tenant.status === "SUSPENDED") return null;
          const db = await openTenantDb(tenant.id);
          if (!db) return null;
          const email = await consumeSignupHandoff(db, handoff.secret);
          if (!email) return null;
          const user = await db.query.users.findFirst({ where: eq(users.email, email) });
          if (!user || user.role !== "SUPERUSER") return null;
          return {
            id: user.id,
            email: user.email,
            name: user.name,
            image: user.image,
            tenantId: tenant.id,
            tenantSlug: tenant.slug,
          } as { id: string; email: string; name: string; image: string | null };
        },
      }),
      Credentials({
        name: "Credentials",
        credentials: {
          email: { label: "Email", type: "text" },
          password: { label: "Password", type: "password" },
          tenantSlug: { label: "Tenant", type: "text" },
          devBypass: { label: "Dev bypass", type: "text" },
        },
        async authorize(credentials) {
          // Dev-only bypass: sign in as the tenant's first SUPERUSER. The
          // returned user flows through the normal jwt callback, so the token
          // shape (tenantId/tenantSlug/role) is identical to a real login.
          if (devBypassEnabled() && credentials?.devBypass === "superuser") {
            const slug =
              (typeof credentials.tenantSlug === "string" && credentials.tenantSlug) ||
              loginSlug ||
              process.env.DEFAULT_TENANT_SLUG ||
              "board";
            const tenant = await getTenantBySlug(slug.toLowerCase());
            if (!tenant) return null;
            const db = await openTenantDb(tenant.id);
            if (!db) return null;
            const su = await db.query.users.findFirst({
              where: eq(users.role, "SUPERUSER"),
            });
            if (!su) return null;
            console.warn(
              `[auth] DEV_BYPASS_AUTH active — signing in as ${su.email} (tenant ${tenant.slug})`
            );
            return {
              id: su.id,
              email: su.email,
              name: su.name,
              image: su.image,
              tenantId: tenant.id,
              tenantSlug: tenant.slug,
            } as { id: string; email: string; name: string; image: string | null };
          }

          // Dev-only bypass: sign in as the env-defined platform admin. The
          // returned user is the same shape as the password path below, so
          // the jwt callback stamps role/tenant identically to a real login.
          if (devBypassEnabled() && credentials?.devBypass === "true") {
            const adminEmail = platformAdminEmail();
            if (!adminEmail) return null;
            console.warn(
              `[auth] DEV_BYPASS_AUTH active — signing in as platform admin ${adminEmail}`
            );
            return {
              id: PLATFORM_ADMIN_USER_ID,
              email: adminEmail,
              name: "Platform Admin",
              image: null,
            };
          }

          if (!credentials?.email || !credentials?.password) return null;
          const email = (credentials.email as string).toLowerCase().trim();
          const password = credentials.password as string;

          // The caller's IP for login throttling, resolved here rather than in
          // the config factory so only real credential attempts pay for it —
          // the factory runs on every auth() session read. Credential sign-in
          // runs as a Next.js server action (req=undefined), where a constant
          // "unknown" would collapse every attempt into a shared
          // `unknown:<email>` bucket, dropping the per-IP component the limiter
          // is built around (and letting anyone lock any account, incl. the
          // platform admin, out for the lockout window). Read the peer IP from
          // the request-scoped headers() in that case.
          let clientIp = "unknown";
          if (req) {
            clientIp = clientIpFromHeaders(req.headers);
          } else {
            try {
              const { headers } = await import("next/headers");
              clientIp = clientIpFromHeaders(await headers());
            } catch {
              // Outside a request scope (no headers()) — leave as "unknown".
            }
          }

          // Brute-force throttle: fail closed if this IP+email bucket is locked.
          // Returning null yields the same generic error as a wrong password,
          // so a locked-out attacker learns nothing about account existence.
          const rlKey = loginRateLimitKey(clientIp, email);
          if (isLoginLocked(rlKey)) return null;

          // Platform admin: env-defined, no DB row, no tenant. Checked before
          // any tenant resolution so /login (unslugged) works with no tenant
          // context at all.
          const adminEmail = platformAdminEmail();
          if (adminEmail && platformAdminPasswordConfigured() && email === adminEmail) {
            // Same rule as the Google path: the door decides
            // (platformAddressAtDoor). At a district's login page where they
            // are a member, this is a district sign-in: their district password
            // or nothing. The platform password is not tried there, and a
            // district that cannot be read refuses rather than falling back to
            // the platform session. Only the platform door, or a district they
            // have no row in, opens the platform session; the sidebar switch
            // (platform-switch.ts) re-authenticates from inside a district.
            const districtSlug =
              (typeof credentials.tenantSlug === "string" && credentials.tenantSlug) ||
              loginSlug;
            if (districtSlug) {
              const atDoor = await districtPasswordAtDoor(districtSlug, email, password);
              const decision = platformAddressAtDoor({
                districtBound: true,
                lookup: atDoor.lookup,
              });
              if (decision === "district" && atDoor.user) {
                clearLoginFailures(rlKey);
                return atDoor.user;
              }
              if (decision !== "platform") {
                if (decision === "district") recordLoginFailure(rlKey);
                return null;
              }
            }

            const valid = await verifyPlatformAdminPassword(password);
            if (!valid) {
              recordLoginFailure(rlKey);
              return null;
            }
            clearLoginFailures(rlKey);
            return {
              id: PLATFORM_ADMIN_USER_ID,
              email: adminEmail,
              name: "Platform Admin",
              image: null,
            };
          }

          // Tenant user: explicit form field first, then the login cookie.
          const slug =
            (typeof credentials.tenantSlug === "string" && credentials.tenantSlug) ||
            loginSlug;
          if (!slug) return null;
          const tenant = await getTenantBySlug(slug.toLowerCase());
          if (!tenant || tenant.status === "SUSPENDED") return null;


          const db = await openTenantDb(tenant.id);
          if (!db) return null;

          const user = await db.query.users.findFirst({
            where: or(eq(users.email, email), eq(users.secondaryEmail, email)),
          });
          // Count a missing user / unset password as a failure too, so the
          // throttle also bounds enumeration attempts against this tenant.
          if (!user || !user.passwordHash) {
            // Burn the same ~cost-12 bcrypt a real user would. Returning early
            // here answered in single-digit ms while a registered account took
            // hundreds, which told an attacker which addresses belong to this
            // district — a roster of board members and staff — without ever
            // guessing a password. The error strings were already identical;
            // this closes the timing side of the same oracle.
            await bcrypt.compare(password, await getDummyPasswordHash());
            recordLoginFailure(rlKey);
            return null;
          }
          const valid = await bcrypt.compare(password, user.passwordHash);
          if (!valid) {
            recordLoginFailure(rlKey);
            return null;
          }
          clearLoginFailures(rlKey);
          return {
            id: user.id,
            email: user.email,
            name: user.name,
            image: user.image,
            // Custom fields picked up by the jwt callback to bind the session
            // to this tenant.
            tenantId: tenant.id,
            tenantSlug: tenant.slug,
          } as { id: string; email: string; name: string; image: string | null };
        },
      }),
    ],
    events: {
      async signOut() {
        // httpOnly cookie would otherwise survive the session cookie going away
        // and overlay the next PLATFORM_ADMIN / SUPERUSER on this browser.
        await clearImpersonationCookie();
      },
      async signIn({ user, account }) {
        logAuthEvent({
          event: "login",
          outcome: "success",
          provider: account?.provider,
          tenant: loginTenant?.slug ?? (user as { tenantSlug?: string }).tenantSlug ?? null,
          email: user.email,
        });
        if (user.id === PLATFORM_ADMIN_USER_ID) return;
        const tenantRef =
          (user as { tenantId?: string }).tenantId ?? loginTenant?.id ?? null;
        if (!tenantRef || !user.id) return;
        const db = await openTenantDb(tenantRef);
        if (!db) return;
        if (account?.provider) {
          await db.insert(loginHistory).values({
            userId: user.id,
            provider: account.provider,
          }).catch((err) => {
            console.error("[auth.signIn] could not record login history:", err);
          });
        }
        // Update stored tokens on each Google sign-in so they stay fresh —
        // unless this sign-in's token is NARROWER than the stored one. Sign-in
        // asks for identity only; include_granted_scopes normally hands back
        // the Drive grant too, but if Google ever omits it, overwriting would
        // silently disconnect the person's Drive until they re-consented.
        if (account?.provider === "google") {
          const hasDrive = (scope: string | null | undefined) =>
            (scope ?? "").split(/\s+/).includes(DRIVE_FILE_SCOPE);
          let keepStored = false;
          if (!hasDrive(account.scope)) {
            const stored = await db.query.accounts
              .findFirst({
                where: and(eq(accounts.provider, "google"), eq(accounts.userId, user.id)),
                columns: { scope: true },
              })
              .catch(() => undefined);
            keepStored = hasDrive(stored?.scope);
          }
          if (!keepStored) {
            await db
              .update(accounts)
              .set({
                access_token: account.access_token,
                refresh_token: account.refresh_token ?? undefined,
                expires_at: account.expires_at,
                scope: account.scope,
              })
              .where(
                and(
                  eq(accounts.provider, "google"),
                  eq(accounts.userId, user.id)
                )
              );
          }
        }
      },
    },
    callbacks: {
      async signIn({ user, account, profile, email }) {
        // Self-service signup is disabled — Google and magic-link sign-in only
        // succeed for users that already exist in the login tenant's `users`
        // table (or the env-defined platform admin via Google). New accounts
        // are created by a PLATFORM_ADMIN (new tenants) or an in-tenant
        // SUPERUSER (new members) via the admin UI.
        if (account?.provider === "google" || account?.provider === "resend") {
          const provider = account.provider;
          const deny = (reason: string) => {
            logAuthEvent({
              event: "login",
              outcome: "denied",
              reason,
              provider,
              tenant: loginTenant?.slug ?? null,
              email: user.email,
            });
            return false;
          };
          if (!user.email) return deny("no_email");
          const emailLower = user.email.toLowerCase();

          // Google must have verified the address it hands us. Membership is
          // matched by address, and so is the platform admin.
          if (account.provider === "google") {
            googleVerifiedAddress = verifiedGoogleEmail(profile);
            if (!googleVerifiedAddress) return deny("email_unverified");
          }

          // `email.verificationRequest` is only set on the request that SENDS
          // the link (POST /api/auth/signin/resend) — not on redeeming one
          // (GET /api/auth/callback/resend), so an admin-sent link keeps
          // working even where a tenant has this switched off. The proxy no
          // longer blocks this path outright; a district now opts in per
          // src/lib/features.ts's selfServiceMagicLinkEnabled.
          if (account.provider === "resend" && email?.verificationRequest) {
            const allowed = await featureEnabled("selfServiceMagicLinkEnabled", {
              tenantId: loginTenant?.id ?? null,
              plan: loginTenant?.plan ?? "DEFAULT",
            });
            if (!allowed) return deny("self_service_disabled");
          }

          // Platform admin: env email, no tenant DB. Google only — magic link
          // still requires a login tenant (the email provider is not registered
          // without one). Checked before the tenant lookup so unslugged
          // /login works, and so a stale bd-login-tenant cookie can't block
          // the platform admin.
          const adminEmail = platformAdminEmail();
          // Google's verified address, not `user.email`: on a repeat sign-in
          // `user` is already the linked row, whose address a district controls.
          if (
            adminEmail &&
            googleSignInIsPlatformAdmin({
              provider: account.provider,
              verifiedGoogleEmail: googleVerifiedAddress,
              adminEmail,
            })
          ) {
            // ...but a district door wins (platformAddressAtDoor): remember the
            // member row so the jwt callback signs them in as that member
            // instead of as the platform admin (see
            // districtMemberForPlatformAdmin). If the district cannot be read,
            // refuse: they asked for their district, and the platform session
            // is not a stand-in for it. The platform door clears
            // bd-login-tenant, so it never gets here with a login tenant and
            // still yields PLATFORM_ADMIN.
            if (loginTenant) {
              let lookup: DistrictDoorLookup = "unavailable";
              if (loginDb) {
                try {
                  const member = await loginDb.query.users.findFirst({
                    where: or(
                      eq(users.email, adminEmail),
                      eq(users.secondaryEmail, adminEmail)
                    ),
                  });
                  districtMemberForPlatformAdmin = member?.id ?? null;
                  lookup = member ? "member" : "not_member";
                  if (member) {
                    // A photo that fails to save is not a reason to refuse.
                    await persistGoogleAvatar(
                      loginDb,
                      member.id,
                      googleAvatarUrl(profile, user),
                      member.image
                    ).catch((err) =>
                      console.error("[auth.signIn] could not save Google avatar:", err)
                    );
                  }
                } catch (err) {
                  console.error("[auth.signIn] district membership lookup failed:", err);
                  districtMemberForPlatformAdmin = null;
                  lookup = "unavailable";
                }
              }
              const decision = platformAddressAtDoor({ districtBound: true, lookup });
              if (decision === "deny") {
                deny("district_unavailable");
                // Back to this district's door with a retry message, not
                // Auth.js's AccessDenied ("your account hasn't been set up").
                return `/${loginTenant.slug}/login?error=DistrictUnavailable`;
              }
            }
            return true;
          }

          // FAIL CLOSED: no resolvable login tenant (missing/stale cookie and
          // no callbackUrl slug) means we cannot know whose database to check.
          if (!loginDb) return deny(loginTenant ? "tenant_suspended" : "no_tenant");
          const existing = await loginDb.query.users.findFirst({
            where: or(eq(users.email, emailLower), eq(users.secondaryEmail, emailLower)),
          });
          if (!existing) {
            // On the request that SENDS a self-service link, a non-member must
            // look exactly like a member: refusing here is a roster oracle.
            // The email is withheld in sendVerificationRequest. Redeeming a
            // link (no `verificationRequest`) still refuses a non-member.
            if (account.provider === "resend" && email?.verificationRequest) return true;
            return deny("not_member");
          }
          if (account.provider === "google") {
            await persistGoogleAvatar(
              loginDb,
              existing.id,
              googleAvatarUrl(profile, user),
              existing.image
            );
          }
          return true;
        }
        // Credentials: authorize() already validated
        return true;
      },
      async jwt({ token, user, account, trigger }) {
        if (user) {
          token.id = user.id;
          // When this session began. A later password change or reset ends it
          // (sessionPredatesPasswordChange, here and in resolveAuth).
          token.signedInAt = Date.now();
          // Bind the session to the tenant the sign-in happened in.
          const u = user as { tenantId?: string; tenantSlug?: string };
          if (u.tenantId) {
            token.tenantId = u.tenantId;
            token.tenantSlug = u.tenantSlug ?? null;
          } else if (user.id !== PLATFORM_ADMIN_USER_ID && loginTenant) {
            // OAuth / magic-link sign-in: tenant comes from the login cookie.
            token.tenantId = loginTenant.id;
            token.tenantSlug = loginTenant.slug;
          }
          const adminEmail = platformAdminEmail();
          // Never `user.email`: for a Google sign-in `user` is the DATABASE row
          // Auth.js linked (possibly by its secondaryEmail), so its address is
          // tenant-controlled. Reading it here let any district SUPERUSER mint
          // PLATFORM_ADMIN by giving a row email=PLATFORM_ADMIN_EMAIL and
          // secondaryEmail=their own Gmail. Only Google's verified address counts.
          const emailIsPlatformAdmin = googleSignInIsPlatformAdmin({
            provider: account?.provider,
            verifiedGoogleEmail: googleVerifiedAddress,
            adminEmail,
          });

          // ── Which door did they knock on? ───────────────────────────────
          // One operator can hold PLATFORM_ADMIN_EMAIL *and* a member row in a
          // district, signing in to both with the same Google account. The
          // door is the signal: the proxy sets bd-login-tenant on
          // /{slug}/login and CLEARS it on the platform path, so a resolved
          // loginTenant means they asked for that district. The signIn callback
          // (which runs first — see districtMemberForPlatformAdmin) resolved
          // their member row there; honor it. A district sign-in that came back
          // as PLATFORM_ADMIN was bounced off every protected district page to
          // /platform/tenants (proxy.ts), and left tenant-scoped state like
          // tour completions with no tenant to write to, so the same tour
          // replayed on every visit.
          //
          // The platform door (PLATFORM_LOGIN_PATH, unslugged /login) still
          // yields PLATFORM_ADMIN, and platform-switch.ts draws the way back up
          // from inside a district. This can only ever NARROW a session: the
          // district row decides nothing but "sign in as this member", and
          // tenantRoleFromDb still refuses to read PLATFORM_ADMIN out of it.
          const districtUserId = emailIsPlatformAdmin
            ? districtMemberForPlatformAdmin
            : null;
          if (districtUserId && loginTenant) {
            token.id = districtUserId;
            token.tenantId = loginTenant.id;
            token.tenantSlug = loginTenant.slug;
            // Let the tenant branch below read the real role out of the
            // district DB rather than inheriting anything already on the token.
            token.role = undefined;
          }

          // Credentials returns PLATFORM_ADMIN_USER_ID; Google OAuth returns a
          // provider-derived id — remap by env email so both paths share the
          // same stable platform-admin identity (shadow FK row, jwt branch).
          const isPlatformAdminUser = resolvesToPlatformAdmin({
            providerUserIsPlatformAdmin: user.id === PLATFORM_ADMIN_USER_ID,
            googleEmailIsPlatformAdmin: emailIsPlatformAdmin,
            districtMemberId: districtUserId,
          });
          if (isPlatformAdminUser) {
            token.id = PLATFORM_ADMIN_USER_ID;
            token.role = "PLATFORM_ADMIN";
            token.tenantId = null;
            token.tenantSlug = null;
            // The live-revocation check below compares token.email with the env
            // address. Pin it to that address rather than whatever row (or
            // provider profile) Auth.js seeded the token from.
            if (adminEmail) token.email = adminEmail;
          }
        }
        const userId = (token.id as string) ?? user?.id;
        if (!userId) return token;

        // ── Platform admin (env-defined, no DB row) ─────────────────────
        if (token.role === "PLATFORM_ADMIN") {
          // Live revocation: the env creds changed → downgrade immediately.
          const adminEmail = platformAdminEmail();
          if (!adminEmail || token.email?.toLowerCase() !== adminEmail) {
            token.role = "PUBLIC";
            return token;
          }
          token.mustChangePassword = false;

          // Impersonation: cookie format "<tenantId>:<userId>" — look the
          // target up in THEIR tenant's database. The cookie is read every
          // request so clearing it immediately ends the overlay; the DB
          // lookup only happens when a cookie is present.
          token.impersonate = null;
          const cookieValue = await readImpersonationCookie();
          const boundTarget = decodeImpersonationCookie(cookieValue, userId);
          if (boundTarget && boundTarget.includes(":")) {
            try {
              const [targetTenantId, targetUserId] = boundTarget.split(":");
              const db = targetTenantId ? await openTenantDb(targetTenantId) : null;
              const target = db
                ? await db.query.users.findFirst({ where: eq(users.id, targetUserId) })
                : null;
              if (target && db) {
                const tenantRow = await getTenantById(targetTenantId);
                const imp: ImpersonationToken = {
                  userId: target.id,
                  name: target.name,
                  email: target.email,
                  image: target.image,
                  role: (target.role as Role | null) ?? "PUBLIC",
                  tenantId: targetTenantId,
                  tenantSlug: tenantRow?.slug ?? null,
                  returnPath: "/platform/users",
                };
                token.impersonate = imp;
              }
            } catch (err) {
              // Transient DB failure (e.g. Neon 429). Fall back to the admin's
              // own identity (impersonate already null) rather than 500ing the
              // request; the overlay re-applies on the next successful read.
              console.error("[auth.jwt] impersonation lookup failed; skipping overlay:", err);
            }
          }
          return token;
        }

        // ── Tenant user: re-read from their tenant DB, throttled ────────
        const tenantId = token.tenantId as string | null | undefined;
        if (!tenantId) {
          token.role = token.role ?? "PUBLIC";
          return token;
        }

        // The jwt callback runs on EVERY session read — every middleware pass,
        // every `/api/auth/session` poll, every server-component render.
        // Re-fetching the user row unconditionally hammered Neon's auth path
        // and tripped its 429 rate limit (which, unhandled, surfaced as
        // function 500s). Throttle to ROLE_REFRESH_TTL_MS: re-fetch on
        // sign-in, on an explicit `update` trigger, when the cached role is
        // missing, or once the cached copy is stale. Warm passes reuse the
        // role already on the token and touch the DB zero times.
        // Admin-initiated role changes still take effect within the TTL
        // without a sign-out.
        const lastRefresh = (token.refreshedAt as number | undefined) ?? 0;
        const needsRefresh =
          !!user ||
          trigger === "update" ||
          token.role === undefined ||
          Date.now() - lastRefresh > ROLE_REFRESH_TTL_MS;

        if (needsRefresh) {
          // A token whose district was deleted: drop its privileges, as for a
          // deleted user row below, instead of failing to open a database that
          // no longer exists on every auth() call.
          if ((await tenantRegistration(tenantId)) === "gone") {
            token.role = "PUBLIC";
            token.refreshedAt = Date.now();
            return token;
          }
          const db = await openTenantDb(tenantId);
          if (!db) {
            // Transient — keep existing claims and back off for the full TTL
            // rather than retry-storming a struggling database.
            token.refreshedAt = Date.now();
            return token;
          }
          try {
            const dbUser = await db.query.users.findFirst({
              where: eq(users.id, userId),
            });
            if (
              dbUser &&
              sessionPredatesPasswordChange(
                token.signedInAt as number | undefined,
                dbUser.passwordChangedAt
              )
            ) {
              // The password was changed or reset after this session began:
              // end it (Auth.js clears the cookie when the callback answers null).
              return null;
            }
            if (dbUser) {
              // Record activity (last-seen), throttled so we write at most once per
              // STALE_MS of activity rather than on every request. dbUser is already
              // loaded here, so the comparison costs nothing extra.
              const STALE_MS = 10 * 60 * 1000;
              if (!dbUser.lastSeenAt || Date.now() - dbUser.lastSeenAt.getTime() > STALE_MS) {
                await db
                  .update(users)
                  .set({ lastSeenAt: new Date() })
                  .where(eq(users.id, userId))
                  .catch(() => {});
              }
              token.mustChangePassword = dbUser.mustChangePassword;
              // users.role IS the tenant role now (membership collapsed into it).
              token.role = tenantRoleFromDb(dbUser.role, "STAFF");
              // Keep name/email/picture in sync with the DB so the navbar
              // avatar keeps working when a user's Google profile photo
              // changes after their initial sign-in.
              token.name = dbUser.name ?? token.name;
              token.email = dbUser.email ?? token.email;
              token.picture = dbUser.image ?? token.picture;
            } else {
              // User row deleted from the tenant DB — drop privileges.
              token.role = "PUBLIC";
            }
            token.refreshedAt = Date.now();
          } catch (err) {
            // Transient DB failure (e.g. a Neon 429 rate-limit burst). Falling
            // through here would throw out of `auth()` and 500 the request, so
            // instead retain whatever role is already cached on the token and
            // serve the request. Advance refreshedAt to back off for the full
            // TTL — retrying on every request during an outage would amplify
            // the very rate limiting we're recovering from.
            console.error("[auth.jwt] role refresh failed; using cached token:", err);
            token.refreshedAt = Date.now();
          }
        }
        // OAuth and magic link users don't have passwords — never force a password change
        if (account?.provider === "google" || account?.provider === "resend") {
          token.mustChangePassword = false;
        }

        // Impersonation overlay for same-tenant SUPERUSER: plain "<userId>"
        // cookie, target must be in this tenant's DB and below SUPERUSER.
        // The cookie is read every request so clearing it immediately ends
        // the overlay; the DB lookup only happens when a cookie is present.
        token.impersonate = null;
        if (token.role === "SUPERUSER") {
          const cookieValue = await readImpersonationCookie();
          const boundTarget = decodeImpersonationCookie(cookieValue, userId);
          if (boundTarget && !boundTarget.includes(":") && boundTarget !== userId) {
            try {
              const db = await openTenantDb(tenantId);
              const target = db
                ? await db.query.users.findFirst({
                    where: eq(users.id, boundTarget),
                  })
                : null;
              if (target) {
                const targetRole: Role = (target.role as Role | null) ?? "PUBLIC";
                if (targetRole !== "SUPERUSER" && targetRole !== "PLATFORM_ADMIN") {
                  const imp: ImpersonationToken = {
                    userId: target.id,
                    name: target.name,
                    email: target.email,
                    image: target.image,
                    role: targetRole,
                    tenantId,
                    tenantSlug: (token.tenantSlug as string | null) ?? null,
                    returnPath: token.tenantSlug
                      ? `/${token.tenantSlug as string}/admin/users`
                      : "/dashboard",
                  };
                  token.impersonate = imp;
                }
              }
            } catch (err) {
              // Transient DB failure (e.g. Neon 429). Fall back to the admin's
              // own identity (impersonate already null) rather than 500ing the
              // request; the overlay re-applies on the next successful read.
              console.error("[auth.jwt] impersonation lookup failed; skipping overlay:", err);
            }
          }
        }

        return token;
      },
      async session({ session, token }) {
        session.user.id = token.id as string;
        session.user.mustChangePassword =
          (token.mustChangePassword as boolean) ?? false;
        session.user.signedInAt = (token.signedInAt as number | undefined) ?? null;

        if (token.role === "PLATFORM_ADMIN") {
          // Platform admins keep their role across all tenants
          session.user.role = "PLATFORM_ADMIN" as Role;
        } else {
          const tenantId = token.tenantId as string | null | undefined;
          if (tenantId) {
            session.user.role = ((token.role ?? "PUBLIC") as Role);
            session.user.tenantId = tenantId;
            // tenantSlug drives /${slug}/... URL prefixing in client code.
            session.user.tenantSlug = (token.tenantSlug as string | null) ?? null;
          } else {
            session.user.role = "PUBLIC" as Role;
          }
        }

        // Apply impersonation overlay last so the rest of the app reads the
        // target user's identity, role, and tenant scope.
        const imp = token.impersonate as ImpersonationToken | null | undefined;
        if (imp) {
          session.user.impersonator = {
            id: token.id as string,
            name: (token.name as string | null) ?? "",
            email: (token.email as string | null) ?? "",
            returnPath: imp.returnPath,
          };
          session.user.id = imp.userId;
          session.user.name = imp.name ?? session.user.name;
          session.user.email = imp.email;
          session.user.image = imp.image ?? null;
          session.user.role = imp.role;
          session.user.tenantId = imp.tenantId ?? undefined;
          session.user.tenantSlug = imp.tenantSlug;
          session.user.mustChangePassword = false;
        }

        return session;
      },
    },
  };
});
