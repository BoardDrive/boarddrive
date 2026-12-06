import { describe, expect, it } from "vitest";
import { tenantRoleFromDb, isPlatformAdminShadowId, PLATFORM_ADMIN_USER_ID } from "./platform-admin";

/**
 * `requireRole` treats PLATFORM_ADMIN as passing every check, and the tenant
 * `users.role` enum can physically hold that value. So the question this
 * answers is: if a bad seed, a restored backup, or one line of raw SQL ever
 * puts PLATFORM_ADMIN in a district's users table, does that user get the
 * whole fleet? The answer has to stay "no" regardless of what the column says.
 */

describe("tenantRoleFromDb", () => {
  it("refuses to read PLATFORM_ADMIN out of a tenant row", () => {
    expect(tenantRoleFromDb("PLATFORM_ADMIN", "STAFF")).toBe("STAFF");
  });

  it("passes real tenant roles through unchanged", () => {
    for (const role of ["SUPERUSER", "ADMIN", "STAFF", "BOARD_MEMBER", "READER"] as const) {
      expect(tenantRoleFromDb(role, "STAFF")).toBe(role);
    }
  });

  it("falls back when the column is null or not a string", () => {
    expect(tenantRoleFromDb(null, "STAFF")).toBe("STAFF");
    expect(tenantRoleFromDb(undefined, "PUBLIC")).toBe("PUBLIC");
    expect(tenantRoleFromDb(42, "STAFF")).toBe("STAFF");
  });
});

describe("isPlatformAdminShadowId", () => {
  // Every spelling below is one Postgres' uuid input accepts as the shadow row.
  it.each([
    PLATFORM_ADMIN_USER_ID,
    PLATFORM_ADMIN_USER_ID.toUpperCase(),
    `{${PLATFORM_ADMIN_USER_ID}}`,
    PLATFORM_ADMIN_USER_ID.replace(/-/g, ""),
    "a000-0000-0000-4000-8000-0000-0000-ad01",
    "{A0000000-00004000-80000000-0000AD01}",
  ])("matches %s", (id) => {
    expect(isPlatformAdminShadowId(id)).toBe(true);
  });

  it("does not match other ids", () => {
    expect(isPlatformAdminShadowId("a0000000-0000-4000-8000-00000000ad02")).toBe(false);
  });
});
