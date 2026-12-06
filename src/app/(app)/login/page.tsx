import { auth, signIn, devBypassEnabled, passwordLoginEnabled } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { isMultiTenant } from "@/lib/deployment";
import { safeCallbackPath } from "@/lib/safe-redirect";
import { getTenantSlug } from "@/lib/tenant";
import { PLATFORM_LOGIN_HEADER, tenantlessFallbackUrl } from "@/lib/platform-login";
import { cookies, headers } from "next/headers";
import { HOME_DISTRICT_COOKIE } from "@/lib/auth-tenant";
import { platformSessionLanding } from "@/lib/platform-landing";
import { logAuthEvent } from "@/lib/auth-log";
import MagicLinkButton from "./magic-link-button";
import { SubmitButton } from "@/components/submit-button";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// Auth.js answers `error=Verification` for an expired token, an already-used
// one, and one that never existed — the same code for all three. That is worth
// preserving rather than pulling apart: distinguishing them would tell someone
// probing tokens which guesses were once real. One message covers all three,
// and the recovery is the same in every case — ask for a fresh link.
const VERIFICATION_ERROR_MESSAGE =
  "That sign-in link has expired or has already been used. Enter your email below and we'll send you a new one.";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; callbackUrl?: string }>;
}) {
  const session = await auth();
  const { error, callbackUrl } = await searchParams;
  // Clamp to same-origin paths — a raw callbackUrl like "https://evil.example"
  // would otherwise turn the login page into an open redirect.
  const safeCallback = safeCallbackPath(callbackUrl);
  const hasExplicitCallback = safeCallback !== "/auth/redirect";

  // The platform-admin form renders only for the obscure PLATFORM_LOGIN_PATH,
  // which the proxy rewrites here with this header attached (and strips from
  // inbound requests, so it can't be forged). Computed up front because the
  // "already signed in" shortcut below must not apply to this door: an
  // operator hitting the secret path while still holding a district session
  // (e.g. also logged in as a tenant ADMIN in the same browser) needs to see
  // the platform Google sign-in button, not get bounced to their district
  // dashboard before they ever get the chance to authenticate as the admin.
  const isPlatformLoginRequest = (await headers()).get(PLATFORM_LOGIN_HEADER) === "1";

  // A magic link that fails verification (a second click, a scanner that got
  // there first) while the person already holds a session needs no error page:
  // the redirect below sends them on to their dashboard.
  if (error === "Verification" && session?.user && !isPlatformLoginRequest) {
    logAuthEvent({
      event: "login",
      outcome: "failure",
      reason: "verification_while_signed_in",
      provider: "resend",
      tenant: session.user.tenantSlug ?? null,
      email: session.user.email,
      alreadySignedIn: true,
    });
  }

  // A platform-admin session that reaches a district's login page is someone
  // the app sent here instead of to /platform (src/lib/platform-landing.ts):
  // show them this district's sign-in, which yields the district session. At
  // the unslugged /login, send it to the district this browser last used, or
  // to /platform when there is none.
  let platformSessionAtDistrictDoor = false;
  if (session?.user?.role === "PLATFORM_ADMIN" && !isPlatformLoginRequest) {
    if (await getTenantSlug()) {
      platformSessionAtDistrictDoor = true;
    } else {
      redirect(platformSessionLanding((await cookies()).get(HOME_DISTRICT_COOKIE)?.value));
    }
  }

  if (
    session?.user &&
    !platformSessionAtDistrictDoor &&
    (!isPlatformLoginRequest || session.user.role === "PLATFORM_ADMIN")
  ) {
    // Resolve the destination directly instead of bouncing through /auth/redirect,
    // which would add an extra visible URL-bar jump.
    if (hasExplicitCallback) {
      redirect(safeCallback);
    }
    if (session.user.role === "PLATFORM_ADMIN") {
      redirect("/platform/tenants");
    }
    // READER has no dashboard — land them on the published archive instead,
    // since the dashboard is drafts-only.
    const landingPath = session.user.role === "READER" ? "archive" : "dashboard";
    if (session.user.tenantSlug) {
      redirect(`/${session.user.tenantSlug}/${landingPath}`);
    }
    if (isMultiTenant()) {
      // Signed in but bound to no district — self-service signup is disabled,
      // so an admin has to add them. Nothing to show them here, and the
      // platform login is not theirs to see: send them to the base URL.
      redirect(tenantlessFallbackUrl());
    }
    redirect(session.user.role === "READER" ? "/archive" : "/dashboard");
  }
  const redirectTo = safeCallback;

  // Which tenant is this login page for? Slugged /{slug}/login pages carry
  // tenant headers (set by the proxy, which also sets the bd-login-tenant
  // cookie that scopes the whole sign-in flow). The unslugged /login in
  // multi-tenant mode has no tenant — it becomes the platform-admin sign-in.
  //
  // Everything this page reads is independent, so it is read in one round.
  // The self-service switch (below) fails closed with no district, so asking
  // it on a tenantless or platform request costs a cached read and nothing else.
  const [{ getPlatformSetting }, { getEmailConfig }, { featureEnabled }] = await Promise.all([
    import("@/lib/settings"),
    import("@/lib/email/send"),
    import("@/lib/features-server"),
  ]);
  const [googleClientId, googleClientSecret, emailConfig, tenantSlug, selfServiceEnabled] =
    await Promise.all([
      getPlatformSetting("googleClientId"),
      getPlatformSetting("googleClientSecret"),
      getEmailConfig(),
      getTenantSlug(),
      isPlatformLoginRequest ? false : featureEnabled("selfServiceMagicLinkEnabled"),
    ]);
  const googleConfigured = !!(googleClientId && googleClientSecret);
  const emailConfigured = emailConfig !== null;

  // Nothing routes a district user to the platform-admin form; the operator
  // reaches it by typing PLATFORM_LOGIN_PATH (isPlatformLoginRequest above).
  if (isPlatformLoginRequest) {
    return <PlatformAdminLogin error={error} googleConfigured={googleConfigured} />;
  }

  // Multi-tenant /login with no district resolved: the proxy normally forwards
  // these to /{slug}/login, so reaching here means there is no tenant to serve.
  // There is no district-agnostic login — fall back to the base URL.
  if (!tenantSlug && isMultiTenant()) {
    redirect(tenantlessFallbackUrl());
  }

  // Gated per-district (Settings → Meeting Tools → Self-Service Sign-In
  // Links) — off by default, since it puts a public "email me a link"
  // endpoint on the login page. Also requires email to be configured
  // platform-wide, same as the admin-initiated flow.
  const selfServiceMagicLinkAvailable = emailConfigured && selfServiceEnabled;

  return (
    <div
      className="min-h-[80vh] flex items-center justify-center px-4"
      style={{ background: "var(--surface-warm)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-8"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        {/* The stacked wordmark (folder over BOARDDRIVE) is the whole lockup. mb-6
            rather than mb-1: the subtitle below only renders when Google is
            configured, so its mt cannot be what separates the logo from the
            card — with password-only sign-in there is no subtitle and the form
            would come straight up against it. The two margins collapse, so this
            is the gap in both cases. */}
        <h1 className="flex justify-center mb-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/boarddrive-wordmark-stacked.svg"
            alt="BoardDrive"
            width={521}
            height={384}
            className="h-32 w-auto"
          />
        </h1>
        {googleConfigured && (
          <p
            className="mt-2 mb-6 text-center"
            style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
          >
            Use your organization account to log in.
          </p>
        )}

        {error === "AccessDenied" && (
          <div
            className="mb-5 px-4 py-3 rounded-lg text-sm"
            style={{
              background: "var(--danger-bg, #fef2f2)",
              border: "1px solid var(--danger-border, #fecaca)",
              color: "var(--danger, #dc2626)",
            }}
          >
            Your account hasn&apos;t been set up yet. Contact your administrator to get access.
          </div>
        )}

        {error === "DistrictUnavailable" && (
          <div
            className="mb-5 px-4 py-3 rounded-lg text-sm"
            style={{
              background: "var(--warning-bg, #fef3c7)",
              border: "1px solid var(--note-line, #e0c890)",
              color: "var(--warning, #92400e)",
            }}
          >
            We couldn&apos;t reach your district just now. Please try signing in again.
          </div>
        )}

        {platformSessionAtDistrictDoor && !error && (
          <div
            className="mb-5 px-4 py-3 rounded-lg text-sm"
            style={{
              background: "var(--surface-warm)",
              border: "1px solid var(--border-light)",
              color: "var(--text-muted)",
            }}
          >
            You&apos;re signed in to Platform Admin. Sign in below to open this district, or{" "}
            <Link href="/platform/tenants" className="underline">
              go to Platform Admin
            </Link>
            .
          </div>
        )}

        {error === "Verification" && (
          <div
            className="mb-5 px-4 py-3 rounded-lg text-sm"
            style={{
              background: "var(--warning-bg, #fef3c7)",
              border: "1px solid var(--note-line, #e0c890)",
              color: "var(--warning, #92400e)",
            }}
          >
            {VERIFICATION_ERROR_MESSAGE}
          </div>
        )}

        {devBypassEnabled() && <DevBypassButton tenantSlug={tenantSlug} />}

        {googleConfigured ? (
          <form
            action={async () => {
              "use server";
              await signIn("google", { redirectTo });
            }}
          >
            <SubmitButton pendingLabel="Redirecting to Google…"
              
              className="w-full flex items-center justify-center gap-3 px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
              style={{
                background: "#000",
                color: "#fff",
                fontSize: "0.9375rem",
              }}
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Sign in with Google
            </SubmitButton>
          </form>
        ) : !selfServiceMagicLinkAvailable && !passwordLoginEnabled() ? (
          <p
            className="mt-1.5 mb-6 text-center"
            style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
          >
            Sign-in is not configured. Ask your district administrator to set up
            Google sign-in, or contact them for a sign-in link.
          </p>
        ) : null}

        {selfServiceMagicLinkAvailable && (
          <div className={googleConfigured ? "mt-3" : undefined}>
            <MagicLinkButton
              redirectTo={redirectTo}
              action={async (formData: FormData) => {
                "use server";
                await signIn("resend", formData);
              }}
            />
          </div>
        )}
        {passwordLoginEnabled() && tenantSlug && (
          <form
            action={async (formData: FormData) => {
              "use server";
              await signIn("credentials", {
                email: String(formData.get("email") ?? ""),
                password: String(formData.get("password") ?? ""),
                tenantSlug,
                redirectTo,
              });
            }}
            className={`space-y-3 ${googleConfigured || selfServiceMagicLinkAvailable ? "mt-5" : ""}`}
          >
            {error === "CredentialsSignin" && (
              <p
                className="text-sm"
                style={{ color: "var(--danger, #dc2626)" }}
                role="alert"
              >
                Sign-in failed. Check your email and password.
              </p>
            )}
            <input
              type="email"
              name="email"
              required
              placeholder="Email"
              autoComplete="username"
              className="w-full px-4 py-3 rounded-xl text-sm"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
            />
            <input
              type="password"
              name="password"
              required
              placeholder="Password"
              autoComplete="current-password"
              className="w-full px-4 py-3 rounded-xl text-sm"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
            />
            <SubmitButton
              pendingLabel="Signing in…"
              className="w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
              style={{ background: "var(--primary-900)", color: "#fff", fontSize: "0.9375rem" }}
            >
              Sign in with password
            </SubmitButton>
          </form>
        )}
        <p className="mt-5 text-center" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
          By signing in you agree to our{" "}
          <a href="https://www.boarddrive.com/terms" target="_blank" rel="noopener" className="font-medium" style={{ color: "var(--primary-900)" }}>Terms of Service</a>
          {" "}and{" "}
          <a href="https://www.boarddrive.com/privacy" target="_blank" rel="noopener" className="font-medium" style={{ color: "var(--primary-900)" }}>Privacy Policy</a>.
        </p>
        <p className="mt-2 text-center" style={{ color: "var(--text-light)", fontSize: "0.75rem" }}>
          BoardDrive is provided by Efficient Schools Group LLC.
        </p>
      </div>
    </div>
  );
}

/**
 * Signed in, but this district does not recognise them.
 *
 * Rendered instead of redirecting, because the redirect is what loops: the
 * page they would be sent to bounces roleless sessions straight back here.
 * Naming the account is the useful part — the cause is almost always that the
 * roster names a different address than the one they signed in with.
 */
function DevBypassButton({ tenantSlug }: { tenantSlug?: string | null } = {}) {
  return (
    <>
      {tenantSlug && (
        <form
          action={async () => {
            "use server";
            await signIn("credentials", {
              devBypass: "superuser",
              tenantSlug: tenantSlug ?? "",
              redirectTo: "/auth/redirect",
            });
          }}
          className="mb-4"
        >
          <SubmitButton pendingLabel="Signing in…"
            
            className="w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
            style={{
              background: "repeating-linear-gradient(45deg, #818cf8, #818cf8 12px, #6366f1 12px, #6366f1 24px)",
              color: "#fff",
              fontSize: "0.9375rem",
            }}
          >
            ⚡ Dev sign-in as SUPERUSER
          </SubmitButton>
        </form>
      )}
      <form
        action={async () => {
          "use server";
          await signIn("credentials", {
            devBypass: "true",
            redirectTo: "/platform/tenants",
          });
        }}
        className="mb-4"
      >
        <SubmitButton pendingLabel="Signing in…"
          
          className="w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
          style={{
            background: "repeating-linear-gradient(45deg, #fbbf24, #fbbf24 12px, #f59e0b 12px, #f59e0b 24px)",
            color: "#1c1917",
            fontSize: "0.9375rem",
          }}
        >
          ⚡ Dev sign-in as PLATFORM ADMIN
        </SubmitButton>
      </form>
    </>
  );
}

function PlatformAdminLogin({
  error,
  googleConfigured,
}: {
  error?: string;
  googleConfigured: boolean;
}) {
  return (
    <div
      className="min-h-[80vh] flex items-center justify-center px-4"
      style={{ background: "var(--surface-warm)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-8"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <h1
          className="font-semibold tracking-tight text-center"
          style={{ fontFamily: "var(--font-display)", fontSize: "1.5rem", color: "var(--text)" }}
        >
          Platform sign in
        </h1>
        <p
          className="mt-1.5 mb-6 text-center"
          style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
        >
          District member? Use your district&apos;s login page:{" "}
          <span className="font-medium" style={{ color: "var(--text)" }}>
            /&#123;your-district&#125;/login
          </span>
        </p>

        {(error === "CredentialsSignin" || error === "AccessDenied") && (
          <div
            className="mb-5 px-4 py-3 rounded-lg text-sm"
            style={{
              background: "var(--danger-bg, #fef2f2)",
              border: "1px solid var(--danger-border, #fecaca)",
              color: "var(--danger, #dc2626)",
            }}
          >
            {googleConfigured
              ? "Sign-in failed. Make sure you're signed in with the platform admin's Google account."
              : "Sign-in failed. Check your email and password."}
          </div>
        )}

        {devBypassEnabled() && <DevBypassButton />}

        {googleConfigured ? (
          <form
            action={async () => {
              "use server";
              await signIn("google", { redirectTo: "/platform/tenants" });
            }}
          >
            <SubmitButton pendingLabel="Redirecting to Google…"
              
              className="w-full flex items-center justify-center gap-3 px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
              style={{
                background: "#000",
                color: "#fff",
                fontSize: "0.9375rem",
              }}
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Sign in with Google
            </SubmitButton>
          </form>
        ) : (
          <form
            action={async (formData: FormData) => {
              "use server";
              await signIn("credentials", {
                email: String(formData.get("email") ?? ""),
                password: String(formData.get("password") ?? ""),
                redirectTo: "/platform/tenants",
              });
            }}
            className="space-y-4"
          >
            <input
              type="email"
              name="email"
              required
              placeholder="Email"
              autoComplete="username"
              className="w-full px-4 py-3 rounded-xl text-sm"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
            />
            <input
              type="password"
              name="password"
              required
              placeholder="Password"
              autoComplete="current-password"
              className="w-full px-4 py-3 rounded-xl text-sm"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text)" }}
            />
            <SubmitButton pendingLabel="Signing in…"
              
              className="w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg cursor-pointer"
              style={{ background: "var(--primary-900)", color: "#fff", fontSize: "0.9375rem" }}
            >
              Sign in
            </SubmitButton>
          </form>
        )}
      </div>
    </div>
  );
}
