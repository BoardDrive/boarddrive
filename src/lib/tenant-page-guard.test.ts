/**
 * guardTenantPage() makes the proxy's decisions for the district pages the
 * proxy no longer fronts. Each case mirrors a branch of handleTenantRouting
 * in src/proxy.ts and must land on the same destination.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: null as null | { user: { tenantId?: string; tenantSlug?: string; role?: string } },
  tenant: { id: "t-lhs", slug: "lhs", status: "ACTIVE" } as null | { id: string; slug: string; status: string },
}));

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("./auth", () => ({ auth: async () => state.session }));
vi.mock("./tenant", () => ({ getTenantBySlug: async () => state.tenant }));

import { guardTenantPage } from "./tenant-page-guard";

const member = (role: string) => ({ user: { tenantId: "t-lhs", tenantSlug: "lhs", role } });
const run = (slug: string, path: string, query: Record<string, string> = {}) =>
  guardTenantPage(slug, path, query).then(
    () => "ALLOW",
    (e: Error) => e.message
  );

describe("guardTenantPage", () => {
  beforeEach(() => {
    state.session = null;
    state.tenant = { id: "t-lhs", slug: "lhs", status: "ACTIVE" };
  });

  it("refuses a reserved word or an unknown or suspended district", async () => {
    expect(await run("admin", "/dashboard")).toBe("REDIRECT /not-found");
    state.tenant = null;
    expect(await run("nosuch", "/dashboard")).toBe("REDIRECT /not-found");
    state.tenant = { id: "t-lhs", slug: "lhs", status: "SUSPENDED" };
    expect(await run("lhs", "/archive")).toBe("REDIRECT /suspended");
  });

  it("sends a signed-out visitor on a member page to this district's login, path and query kept", async () => {
    expect(await run("lhs", "/meetings/abc/edit", { view: "minutes" })).toBe(
      "REDIRECT /lhs/login?callbackUrl=%2Flhs%2Fmeetings%2Fabc%2Fedit%3Fview%3Dminutes"
    );
  });

  it("lets anyone open the public pages", async () => {
    expect(await run("lhs", "/archive")).toBe("ALLOW");
    expect(await run("lhs", "/")).toBe("ALLOW");
    expect(await run("lhs", "/meetings/abc")).toBe("ALLOW");
  });

  it("keeps a member of another district in their own district", async () => {
    state.session = { user: { tenantId: "t-other", tenantSlug: "other", role: "ADMIN" } };
    expect(await run("lhs", "/archive", { q: "x" })).toBe("REDIRECT /other/archive?q=x");
    expect(await run("lhs", "/dashboard")).toBe("REDIRECT /login?error=AccessDenied");
  });

  it("sends a platform-admin session to the district's sign-in, never to /platform", async () => {
    state.session = { user: { role: "PLATFORM_ADMIN" } };
    expect(await run("lhs", "/dashboard")).toBe(
      `REDIRECT /lhs/login?callbackUrl=${encodeURIComponent("/lhs/dashboard")}`
    );
    expect(await run("lhs", "/archive")).toBe("ALLOW");
  });

  it("closes the admin tree to non-admins and opens it to admins", async () => {
    state.session = member("BOARD_MEMBER");
    expect(await run("lhs", "/admin/users")).toBe("REDIRECT /lhs/dashboard");
    expect(await run("lhs", "/dashboard")).toBe("ALLOW");
    state.session = member("SUPERUSER");
    expect(await run("lhs", "/admin/users")).toBe("ALLOW");
  });
});
