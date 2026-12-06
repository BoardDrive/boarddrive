import { describe, expect, it } from "vitest";
import { rootRedirectPath } from "./root-redirect";

const session = (role: string | null, tenantSlug: string | null) => ({
  user: { role, tenantId: tenantSlug ? "t-1" : null, tenantSlug },
});

describe("rootRedirectPath", () => {
  it("keeps the default district's root for anonymous visitors", () => {
    expect(rootRedirectPath("lhs", null)).toBe("/lhs/");
  });

  it("sends a district member straight to their dashboard", () => {
    expect(rootRedirectPath("lhs", session("BOARD_MEMBER", "lhs"))).toBe("/lhs/dashboard");
    expect(rootRedirectPath("lhs", session("SUPERUSER", "lhs"))).toBe("/lhs/dashboard");
  });

  it("sends a member of another district to their own dashboard (where the old chain ended)", () => {
    expect(rootRedirectPath("lhs", session("STAFF", "other-district"))).toBe(
      "/other-district/dashboard"
    );
  });

  it("sends a READER to their district's archive, not a dashboard", () => {
    expect(rootRedirectPath("lhs", session("READER", "lhs"))).toBe("/lhs/");
  });

  it("leaves the platform admin on the default district's root", () => {
    expect(rootRedirectPath("lhs", session("PLATFORM_ADMIN", null))).toBe("/lhs/");
  });

  it("ignores a session with no district or a malformed slug", () => {
    expect(rootRedirectPath("lhs", session("STAFF", null))).toBe("/lhs/");
    expect(rootRedirectPath("lhs", session("STAFF", "/evil.example"))).toBe("/lhs/");
    expect(rootRedirectPath("lhs", session("STAFF", "Bad Slug"))).toBe("/lhs/");
  });
});
