import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SELF_HOSTED_RELEASE } from "@/lib/distribution";

/**
 * First-run setup (src/lib/setup/first-run.ts): open only while the install has
 * no district, the district lands at DEFAULT_TENANT_SLUG (where the root
 * redirect sends everyone), and the first superuser gets a working password.
 */

let existing: { id: string; slug: string } | undefined;
vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({ query: { tenants: { findFirst: async () => existing } } }),
}));

const createTenant = vi.fn();
vi.mock("@/lib/db/create-tenant", () => ({ createTenant }));

const updates: Record<string, unknown>[] = [];
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => updates.push(v) }) }),
  }),
}));
vi.mock("@/lib/db/schema", () => ({ users: { email: "email" } }));

let multi = false;
vi.mock("@/lib/deployment", () => ({ isMultiTenant: () => multi }));

const { firstRunNeeded, firstRunSlug, runFirstSetup, validateFirstRun } = await import("./first-run");
const bcrypt = (await import("bcryptjs")).default;

const INPUT = { districtName: "Lincoln USD", name: "Pat Lee", email: "Pat@Lincoln.org", password: "correct horse battery" };

beforeEach(() => {
  existing = undefined;
  multi = false;
  updates.length = 0;
  createTenant.mockReset();
  delete process.env.DEFAULT_TENANT_SLUG;
});
afterEach(() => {
  delete process.env.DEFAULT_TENANT_SLUG;
});

describe("firstRunNeeded", () => {
  it("is open with no district and closed once one exists", async () => {
    expect(await firstRunNeeded()).toBe(true);
    existing = { id: "t1", slug: "board" };
    expect(await firstRunNeeded()).toBe(false);
  });

  it("never opens on the multi-tenant product", async () => {
    multi = true;
    expect(await firstRunNeeded()).toBe(false);
  });
});

describe("firstRunSlug", () => {
  it("uses DEFAULT_TENANT_SLUG so the root redirect finds the district", () => {
    expect(firstRunSlug("Lincoln USD", { DEFAULT_TENANT_SLUG: "Board" })).toBe("board");
  });
  it("otherwise derives one from the name", () => {
    const off = { NEON_SINGLE_PROJECT: "false" };
    expect(firstRunSlug("Lincoln Unified S.D. #1", off)).toBe("lincoln-unified-s-d-1");
    expect(firstRunSlug("!", off)).toBe("board");
  });
  it("is board when single-project mode is on by default (the self-hosted release)", () => {
    expect(firstRunSlug("Lincoln USD", {})).toBe(SELF_HOSTED_RELEASE ? "board" : "lincoln-usd");
  });
});

describe("validateFirstRun", () => {
  it("accepts a complete form", () => {
    expect(validateFirstRun(INPUT)).toBeNull();
  });
  it("refuses a short password and a bad email", () => {
    expect(validateFirstRun({ ...INPUT, password: "short" })).toMatch(/12 characters/);
    expect(validateFirstRun({ ...INPUT, email: "nope" })).toMatch(/email/);
  });
});

describe("runFirstSetup", () => {
  it("creates the district with its superuser and sets a bcrypt password", async () => {
    process.env.DEFAULT_TENANT_SLUG = "board";
    createTenant.mockResolvedValueOnce({ ok: true, tenant: { id: "t1" } });
    expect(await runFirstSetup(INPUT)).toEqual({ ok: true, slug: "board" });
    expect(createTenant).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "board",
        adminEmail: "pat@lincoln.org",
        plan: "CORE_PORTAL_PRO",
        extraSettings: { selfServiceMagicLinkEnabled: "true" },
      })
    );
    const hash = updates[0]?.passwordHash as string;
    expect(await bcrypt.compare(INPUT.password, hash)).toBe(true);
  });

  it("refuses once a district exists, without creating anything", async () => {
    existing = { id: "t1", slug: "board" };
    expect(await runFirstSetup(INPUT)).toMatchObject({ ok: false, status: 409 });
    expect(createTenant).not.toHaveBeenCalled();
  });
});
