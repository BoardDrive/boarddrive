/**
 * A member clicking a dead sign-in link has to land somewhere that explains
 * itself, in their own district. Two things make that work, and both are easy
 * to undo by accident:
 *
 *   1. The link goes to /{slug}/auth/link -- a page of ours, which the proxy
 *      resolves the slug for (setting bd-login-tenant) before handing off to
 *      the UNSLUGGED Auth.js callback. Slugging the callback itself 400s every
 *      link, because Auth.js cannot parse its action out of /{slug}/api/auth/.
 *   2. The login page renders something for `error=Verification`. It renders
 *      nothing for unknown codes, so a missing branch is a silent blank form.
 */
import { describe, it, expect } from "vitest";
import { isPublicTenantPath } from "./tenant-route-guard";
import { readFileSync } from "fs";
import { join } from "path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("the sign-in link goes through the district bounce route", () => {
  const source = read("src/ee/auth/send-magic-link.ts");

  it("points a slugged link at /{slug}/auth/link, not at the callback", () => {
    expect(source).toContain("`${base}/${slug}/auth/link`");
  });

  // The bug that shipped once (c7d3c2d): the proxy rewrites /{slug}/... fine,
  // but Auth.js parses the ORIGINAL pathname to find its action, cannot strip
  // its /api/auth basePath from a slugged path, and answers 400. Every link
  // minted that way is dead on arrival.
  it("never puts the district slug in front of /api/auth", () => {
    expect(source).not.toMatch(/\$\{slug\}\/api\/auth/);
    expect(source).not.toContain("${slugPrefix}/api/auth");
  });

  it("still goes straight to the unslugged callback when no slug is known", () => {
    expect(source).toContain("`${base}/api/auth/callback/resend`");
  });
});

describe("the bounce route", () => {
  const page = read("src/app/(app)/auth/link/page.tsx");

  it("forwards to the unslugged Auth.js callback", () => {
    expect(page).toContain("/api/auth/callback/resend?");
  });

  // A sign-in email is the ideal carrier for an open redirect: it is expected,
  // it is clicked without inspection, and it comes from a trusted sender. The
  // destination is built here and never read from the query.
  it("builds its destination rather than reading one from the query", () => {
    // The accepted query shape is the assertion: token and email, nothing
    // else. A callbackUrl arriving from the URL would make this page forward
    // wherever the sender liked.
    const shape = page.slice(page.indexOf("searchParams: Promise<"));
    expect(shape.slice(0, shape.indexOf(">"))).not.toContain("callbackUrl");
  });

  // The bd-login-tenant cookie set on this same render is one way the
  // callback resolves its tenant, but it depends on whoever fetched this URL
  // persisting Set-Cookie and sending it back — not true of an isolated fetch
  // from an email-security scanner. Stamping the slug into callbackUrl gives
  // the callback a second, cookie-independent way to resolve the same tenant.
  it("stamps the resolved tenant slug into callbackUrl instead of a fixed path", () => {
    expect(page).toContain("getTenantContext");
    expect(page).toContain("callbackUrl: slug");
    expect(page).toContain("/auth/redirect`");
    expect(page).not.toContain('callbackUrl: "/auth/redirect"');
  });

  it("only ever forwards the token and the email as query params", () => {
    const forwarded = page.slice(page.indexOf("new URLSearchParams"));
    expect(forwarded).toContain("token,");
    expect(forwarded).toContain("email,");
  });

  it("rejects a malformed token with the same answer an expired one gets", () => {
    expect(page).toContain("TOKEN_RE");
    expect(page).toContain('redirect("/login?error=Verification")');
  });

  // A valid token used to be redeemed by a bare server redirect — which meant
  // an email-security scanner fetching the link out of the message body (a
  // single isolated GET, no click, usually no JS) redeemed it before the
  // recipient ever saw the email, and the real click landed on "Verification"
  // instead of signing them in. Requiring an actual click keeps a scanner's
  // fetch of this page from ever reaching the token-redeeming callback.
  it("requires a click before redeeming a well-formed token, rather than redirecting automatically", () => {
    const body = page.slice(page.indexOf("const href ="));
    expect(body).not.toMatch(/^\s*redirect\(/m);
    expect(body).toContain("href={href}");
  });

  it("is never cached — the URL carries a single-use token", () => {
    // Cache Components: request-time rendering is declared with connection(),
    // ahead of any read of the token.
    const call = page.indexOf("await connection();");
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(page.indexOf("await searchParams"));
  });
});

describe("the proxy lets the bounce route through", () => {
  const proxy = read("src/proxy.ts");

  // Two separate conditions, both required. Public-path: the member is not
  // signed in yet, so gating it would redirect the click and drop the token.
  it("treats /auth/link as a public tenant path", () => {
    // The list lives in src/lib/tenant-route-guard.ts, shared by the proxy and
    // the page guard of the district pages the proxy no longer fronts.
    expect(isPublicTenantPath("/auth/link")).toBe(true);
    expect(proxy).toContain("isPublicTenantPath_(decodedRestPath)");
  });

  // Cookie: this is the entire reason the bounce route exists.
  it("sets the login-tenant cookie on /auth/link", () => {
    const cookieBlock = proxy.slice(proxy.indexOf("const setLoginTenantCookie"));
    expect(cookieBlock.slice(0, 600)).toContain('decodedRestPath === "/auth/link"');
  });

  it("still covers /api/auth for the OAuth round trip", () => {
    expect(proxy).toContain('decodedRestPath.startsWith("/api/auth")');
  });
});

describe("the login page explains an expired link", () => {
  const page = read("src/app/(app)/login/page.tsx");

  it("renders a branch for Auth.js's Verification error", () => {
    expect(page).toContain('error === "Verification"');
  });

  it("tells the member what to do next rather than only what went wrong", () => {
    expect(page).toContain("VERIFICATION_ERROR_MESSAGE");
    expect(page).toMatch(/send you a new one/);
  });

  // Auth.js answers `Verification` for expired, already-used and never-existed
  // alike. Splitting that into distinct messages would tell someone probing
  // tokens which guesses were once real. Counts rendered branches only: the
  // signed-in shortcut also tests the code, but to log, not to show anything.
  it("uses one message for every Verification cause", () => {
    expect(page.match(/\{error === "Verification" &&/g)?.length).toBe(1);
    expect(page).not.toMatch(/already been used\b[^"]*<\/div>\s*\)\}\s*\{error === "Verification"/);
  });
});
