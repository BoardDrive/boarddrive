import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getTenantContext } from "@/lib/tenant";
import { logAuthEvent } from "@/lib/auth-log";
import BoardDriveFlatMark from "@/components/boarddrive-flat-mark";
import { SignInLink } from "./sign-in-link";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * District-aware entry point for an admin-sent sign-in link.
 *
 * A sign-in link is clicked cold: a month-old email, a phone, no session and
 * no cookie. When the token is good none of that matters — the token itself
 * identifies the member. When it has expired, Auth.js has nothing left to go
 * on, gives up, and redirects to `pages.error` ("/login"). On a multi-tenant
 * deployment that bare /login cannot name a district, so it falls through to
 * the base URL and the member lands on a public archive instead of a sign-in
 * prompt with an explanation.
 *
 * The fix has to put the district in the URL *before* Auth.js runs. It cannot
 * go in front of the callback itself: `src/proxy.ts` would rewrite
 * /{slug}/api/auth/... happily, but Auth.js parses the ORIGINAL pathname to
 * find its action, fails to strip its /api/auth basePath, and answers 400 —
 * every link minted that way is dead on arrival (see the note in
 * src/ee/auth/send-magic-link.ts, and the revert in c7d3c2d).
 *
 * So the email points here instead. This is an ordinary page under the tenant
 * prefix, which means the proxy resolves the slug and sets `bd-login-tenant`
 * on the way in. That cookie is one of two ways the callback resolves its
 * tenant DB (`resolveLoginTenantSlug`, src/lib/auth-tenant.ts) — the other is
 * a slug found in the callback's own `callbackUrl` query param. This page
 * stamps the slug into that param itself (`getTenantContext()`, read from the
 * proxy's signed headers rather than the cookie) so tenant resolution
 * survives even when the cookie doesn't ride along — e.g. an email-security
 * scanner (Safe Links, Proofpoint, Mimecast) that fetches this URL in an
 * isolated request with no cookie jar. Without it, that fetch hit
 * `/api/auth/callback/resend` with no resolvable tenant, the Resend provider
 * was never registered for the request, and Auth.js threw "Provider with id
 * resend not found" instead of redeeming or rejecting the token.
 *
 * That still leaves the token itself: a scanner's fetch of THIS page used to
 * complete the entire redemption chain on its own (server redirect straight
 * into the callback), burning the one-time token before the real recipient
 * ever clicked. So this page no longer auto-redirects — it renders an
 * interstitial the person has to click through. A scanner that fetches the
 * emailed URL and stops there (the common case) never touches the token; the
 * link is only redeemed by a live click.
 *
 * This route is deliberately dumb: it validates shape, copies exactly two
 * values through, and builds the redirect target itself. It never reads a
 * destination from the query string — that would make a sign-in email the
 * perfect open-redirect carrier.
 */

// The URL carries a single-use token. Never cache or prerender it.

/** Auth.js mints these as 32 random bytes, hex-encoded. */
const TOKEN_RE = /^[a-f0-9]{64}$/i;

export default async function AuthLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string }>;
}) {
  // Never prerendered or cached: the URL carries a single-use token. (This was
  // `dynamic = "force-dynamic"`, which Cache Components does not allow.)
  await connection();
  const { token, email } = await searchParams;

  // A malformed or absent token is not worth forwarding — Auth.js would reject
  // it and produce the same destination anyway, minus one round trip. Answer
  // with the same message an expired link gets: the two are indistinguishable
  // to the person holding the email, and saying which is which would tell
  // someone probing tokens whether a guess was well-formed.
  if (!token || !TOKEN_RE.test(token) || !email || !email.includes("@")) {
    logAuthEvent({
      event: "login",
      outcome: "failure",
      reason: "malformed_link",
      provider: "resend",
      claimedEmail: email?.includes("@") ? email : null,
    });
    redirect("/login?error=Verification");
  }

  // Read from the proxy's signed headers rather than the bd-login-tenant
  // cookie — this render IS the request that cookie gets set on, and a
  // scanner that fetches this URL without persisting Set-Cookie must still
  // produce a callbackUrl the next request can resolve a tenant from.
  const { slug } = await getTenantContext();

  // Built here, never taken from the query. The href stays same-origin and
  // relative by construction — this page never reads a destination out of
  // its own query string, which would make a sign-in email the perfect
  // open-redirect carrier.
  const callback = new URLSearchParams({
    token,
    email,
    callbackUrl: slug ? `/${slug}/auth/redirect` : "/auth/redirect",
  });
  const href = `/api/auth/callback/resend?${callback.toString()}`;

  // Deliberately NOT an automatic redirect. Email-security scanners (Safe
  // Links, Proofpoint, Mimecast) fetch a link straight out of the email body
  // to check it before the recipient sees it — a single isolated GET, with no
  // click and usually no JS. When this page auto-redirected into the
  // token-redeeming callback, that one scanner fetch was enough to burn the
  // one-time token, and the real recipient's click landed on "Verification"
  // (already used) instead of signing them in. Requiring a real click here
  // means a scanner that only fetches the emailed URL never reaches the
  // callback at all.
  return (
    <div
      className="min-h-[80vh] flex items-center justify-center px-4"
      style={{ background: "var(--surface-warm)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-8 text-center"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <h1 className="flex items-center justify-center gap-2.5 mb-6">
          <span aria-hidden="true" className="contents">
            <BoardDriveFlatMark className="h-8 w-auto" />
          </span>
          <span
            className="font-extrabold tracking-tight leading-none"
            style={{ fontFamily: "var(--font-display)", fontSize: "1.75rem", color: "var(--primary-900)", letterSpacing: "-0.03em" }}
          >
            BoardDrive
          </span>
        </h1>
        <p style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
          You&apos;ve been sent a one-time sign-in link.
        </p>
        <SignInLink href={href} />
        <p className="mt-4" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
          This link can only be used once.
        </p>
      </div>
    </div>
  );
}
