import { describe, it, expect } from "vitest";
import { tenantRouteDenial, decodePathStrict } from "./tenant-route-guard";

/**
 * Regression: proxy()'s /admin and /platform role checks sit after
 * handleTenantRouting(), which returns a rewrite for every /{slug}/... path —
 * so they never ran on the slugged URLs the app links to.
 */
describe("tenantRouteDenial", () => {
  const ADMIN_TREE = ["/admin", "/admin/users", "/admin/settings/meeting"];

  it("refuses the admin tree to non-admin tenant roles", () => {
    for (const role of ["STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"]) {
      for (const p of ADMIN_TREE) {
        expect(tenantRouteDenial(p, role)).toBe("admin");
      }
    }
  });

  it("allows the admin tree to ADMIN and above", () => {
    for (const role of ["ADMIN", "SUPERUSER", "PLATFORM_ADMIN"]) {
      for (const p of ADMIN_TREE) {
        expect(tenantRouteDenial(p, role)).toBeNull();
      }
    }
  });

  it("refuses the platform tree to every tenant role", () => {
    for (const role of ["READER", "STAFF", "ADMIN", "SUPERUSER"]) {
      expect(tenantRouteDenial("/platform", role)).toBe("platform");
      expect(tenantRouteDenial("/platform/tenants", role)).toBe("platform");
    }
  });

  it("refuses when the role claim is missing", () => {
    expect(tenantRouteDenial("/admin/users", undefined)).toBe("admin");
    expect(tenantRouteDenial("/admin/users", null)).toBe("admin");
  });

  it("matches whole segments only", () => {
    expect(tenantRouteDenial("/administrators", "READER")).toBeNull();
    expect(tenantRouteDenial("/platformx", "READER")).toBeNull();
  });

  it("leaves ordinary tenant paths alone", () => {
    for (const p of ["/dashboard", "/meetings/abc/edit", "/policies", "/archive"]) {
      expect(tenantRouteDenial(p, "READER")).toBeNull();
    }
  });

  it("catches percent-encoded attempts once decoded", () => {
    expect(tenantRouteDenial(decodePathStrict("/%61dmin/users")!, "READER")).toBe("admin");
    expect(tenantRouteDenial(decodePathStrict("/admin%2fusers")!, "READER")).toBe("admin");
  });
});

describe("decodePathStrict", () => {
  it("decodes normally", () => {
    expect(decodePathStrict("/admin%2Fusers")).toBe("/admin/users");
  });

  it("returns null on a malformed escape rather than throwing or guessing", () => {
    expect(decodePathStrict("/%ZZ")).toBeNull();
    expect(decodePathStrict("/%")).toBeNull();
  });

  /**
   * Why null and not the raw path: the raw form satisfies the proxy's PUBLIC
   * allowlist where the decoded form never would, so a raw fallback would open
   * a path the decode was there to close.
   */
  it("does not hand back a value that satisfies the public allowlist", () => {
    const raw = "/meetings/ab%ZZc";
    expect(raw.match(/^\/meetings\/[^/]+$/)).not.toBeNull();
    expect(decodePathStrict(raw)).toBeNull();
  });
});
