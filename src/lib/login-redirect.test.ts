import { describe, expect, it } from "vitest";
import { resolveTenantlessLoginSlug, tenantLoginPath } from "./login-redirect";

/**
 * The rule these encode: a deep link is a request to sign in, a bare tenant
 * root is a request to browse. /{slug} keeps rewriting to the public archive;
 * anything after the slug that isn't public sends an unauthenticated visitor
 * to /{slug}/login with the original path preserved.
 */

describe("tenantLoginPath", () => {
  it("points at the district's own login door", () => {
    expect(tenantLoginPath("lhs")).toBe("/lhs/login");
  });

  it("carries the requested path back as callbackUrl", () => {
    expect(tenantLoginPath("lhs", "/lhs/dashboard")).toBe(
      "/lhs/login?callbackUrl=%2Flhs%2Fdashboard"
    );
  });

  it("preserves a query string on the deep link", () => {
    expect(tenantLoginPath("lhs", "/lhs/admin/users?tab=invites")).toBe(
      "/lhs/login?callbackUrl=%2Flhs%2Fadmin%2Fusers%3Ftab%3Dinvites"
    );
  });

  it("drops an off-origin callback rather than becoming an open redirect", () => {
    expect(tenantLoginPath("lhs", "https://evil.example/steal")).toBe("/lhs/login");
    expect(tenantLoginPath("lhs", "//evil.example/steal")).toBe("/lhs/login");
    expect(tenantLoginPath("lhs", "/\\evil.example")).toBe("/lhs/login");
  });
});

describe("resolveTenantlessLoginSlug", () => {
  it("prefers the signed-in user's own district", () => {
    expect(
      resolveTenantlessLoginSlug({
        sessionSlug: "lhs",
        cookieSlug: "other",
        callbackUrl: "/third/dashboard",
      })
    ).toBe("lhs");
  });

  it("falls back to the login-tenant cookie", () => {
    expect(
      resolveTenantlessLoginSlug({ cookieSlug: "LHS", callbackUrl: "/third/dashboard" })
    ).toBe("lhs");
  });

  it("reads the district out of a cold deep link's callbackUrl", () => {
    // No session, no cookie — an emailed /{slug}/dashboard link. This is the
    // case that used to bounce the visitor to the public archive.
    expect(resolveTenantlessLoginSlug({ callbackUrl: "/lhs/dashboard" })).toBe("lhs");
    expect(resolveTenantlessLoginSlug({ callbackUrl: "/lhs/admin/users?tab=x" })).toBe(
      "lhs"
    );
  });

  it("does not invent a district from a reserved first segment", () => {
    for (const cb of ["/dashboard", "/admin/users", "/meetings/abc", "/login"]) {
      expect(resolveTenantlessLoginSlug({ callbackUrl: cb })).toBeNull();
    }
  });

  it("ignores a malformed cookie instead of trusting it", () => {
    expect(
      resolveTenantlessLoginSlug({ cookieSlug: "../etc/passwd", callbackUrl: null })
    ).toBeNull();
  });

  it("ignores an off-origin callbackUrl", () => {
    expect(resolveTenantlessLoginSlug({ callbackUrl: "https://evil.example/lhs" })).toBeNull();
    expect(resolveTenantlessLoginSlug({ callbackUrl: "//evil.example/lhs" })).toBeNull();
  });

  it("returns null when nothing names a district", () => {
    expect(resolveTenantlessLoginSlug({})).toBeNull();
  });
});
