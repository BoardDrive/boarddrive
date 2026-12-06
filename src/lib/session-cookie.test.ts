import { describe, expect, it } from "vitest";
import { hasSessionCookie, isSessionCookieName } from "./session-cookie";

/**
 * This predicate decides whether the proxy runs the auth stack at all, so it
 * has to match every name Auth.js can actually write. A false negative on a
 * real signed-in request would make the proxy treat that user as anonymous —
 * on a public path that is only a missed cross-tenant redirect, but on a
 * protected one it is a spurious bounce to the login page.
 *
 * Names come from `defaultCookies()` and `SessionStore` in
 * @auth/core/lib/utils/cookie.js: `authjs.session-token`, `__Secure-` prefixed
 * on https, and `.0`/`.1`/… suffixed when the token is chunked.
 */

describe("isSessionCookieName", () => {
  it("matches every name Auth.js writes for the session token", () => {
    for (const name of [
      "authjs.session-token",
      "__Secure-authjs.session-token",
      "authjs.session-token.0",
      "__Secure-authjs.session-token.0",
      "__Secure-authjs.session-token.11",
    ]) {
      expect(isSessionCookieName(name), name).toBe(true);
    }
  });

  it("does not match Auth.js's other cookies", () => {
    for (const name of [
      "authjs.callback-url",
      "__Secure-authjs.callback-url",
      "authjs.csrf-token",
      "__Host-authjs.csrf-token",
      "authjs.pkce.code_verifier",
      "bd-login-tenant",
    ]) {
      expect(isSessionCookieName(name), name).toBe(false);
    }
  });

  it("is anchored — a lookalike name does not slip through", () => {
    for (const name of [
      "xauthjs.session-token",
      "authjs.session-token-evil",
      "authjs.session-tokenx",
      "authjs.session-token.",
      "authjs.session-token.a",
      "prefix.authjs.session-token",
    ]) {
      expect(isSessionCookieName(name), name).toBe(false);
    }
  });
});

describe("hasSessionCookie", () => {
  it("is false for a cookie jar with no session", () => {
    expect(hasSessionCookie([])).toBe(false);
    expect(hasSessionCookie(["bd-login-tenant", "authjs.csrf-token"])).toBe(false);
  });

  it("is true as soon as one chunk is present", () => {
    expect(
      hasSessionCookie(["authjs.csrf-token", "__Secure-authjs.session-token.1"])
    ).toBe(true);
  });
});
