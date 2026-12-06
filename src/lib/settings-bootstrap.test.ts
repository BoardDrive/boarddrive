import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The snapshot is now the single source for two callers — GET /api/settings and
 * the settings pages' server components — so what matters is that the
 * corrections the raw rows don't carry survive the extraction: the non-Pro
 * consent pin, and the districtName derived from the first member's domain.
 * The drizzle chain is stubbed; ordering rows is the driver's job.
 */

const getAuthUser = vi.fn();
const getTenantDb = vi.fn();
const getTenantPlan = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api-auth", () => ({ getAuthUser: () => getAuthUser() }));
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: () => getTenantDb() }));
vi.mock("@/lib/tenant", () => ({ getTenantPlan: () => getTenantPlan() }));

const { buildSettingsSnapshot, loadSettingsSnapshot } = await import("./settings-bootstrap");

type Row = { key: string; value: string };

let rows: Row[];
let firstUserEmail: string | null;

/**
 * Two different chains hang off the same `select()`: the bare settings read and
 * the `.from().orderBy().limit()` used for the first user. Distinguished by
 * whether select() was given a projection, which is what the real code does.
 */
function stubDb() {
  return {
    select: (projection?: unknown) =>
      projection
        ? {
            from: () => ({
              orderBy: () => ({
                limit: async () =>
                  firstUserEmail === null ? [] : [{ email: firstUserEmail }],
              }),
            }),
          }
        : { from: async () => rows },
  } as never;
}

beforeEach(() => {
  rows = [];
  firstUserEmail = null;
});

describe("buildSettingsSnapshot", () => {
  it("flattens settings rows into a key/value map", async () => {
    rows = [
      { key: "districtName", value: "Westfield" },
      { key: "defaultLocation", value: "Board Room" },
    ];
    const data = await buildSettingsSnapshot(stubDb());
    expect(data.districtName).toBe("Westfield");
    expect(data.defaultLocation).toBe("Board Room");
  });

  it("leaves the stored consent mode alone — every plan chooses for itself", async () => {
    rows = [
      { key: "districtName", value: "Westfield" },
      { key: "attachmentAiConsentMode", value: "always" },
    ];
    const data = await buildSettingsSnapshot(stubDb());
    expect(data.attachmentAiConsentMode).toBe("always");
  });

  it("derives districtName from the first member's email domain when unset", async () => {
    firstUserEmail = "clerk@west-fork.k12.us";
    const data = await buildSettingsSnapshot(stubDb());
    expect(data.districtName).toBe("West Fork");
  });

  it("does not overwrite a stored districtName", async () => {
    rows = [{ key: "districtName", value: "Stored Name" }];
    firstUserEmail = "clerk@somewhere.org";
    const data = await buildSettingsSnapshot(stubDb());
    expect(data.districtName).toBe("Stored Name");
  });

  it("leaves districtName absent when there is no member to derive it from", async () => {
    const data = await buildSettingsSnapshot(stubDb());
    expect(data.districtName).toBeUndefined();
  });
});

/**
 * brandLogo is a base64 PNG, so who sends it matters more than for any other
 * key. AppShell hands it to RoleProvider already — except for a PLATFORM_ADMIN
 * session, whose district branding it strips. Get that branch backwards and
 * either the payload carries the logo twice, or the branding card seeds itself
 * empty and the next save writes that emptiness back.
 */
describe("loadSettingsSnapshot: who carries brandLogo", () => {
  beforeEach(() => {
    rows = [
      { key: "districtName", value: "Westfield" },
      { key: "brandLogo", value: "data:image/png;base64,AAAA" },
    ];
    getTenantDb.mockResolvedValue(stubDb());
    getTenantPlan.mockResolvedValue("PRO");
  });

  it("omits it for a SUPERUSER, whose shell already supplied it", async () => {
    getAuthUser.mockResolvedValue({ role: "SUPERUSER" });
    const data = await loadSettingsSnapshot({ withBrandLogo: true });
    expect(data).not.toBeNull();
    expect(data).not.toHaveProperty("brandLogo");
    expect(data!.districtName).toBe("Westfield");
  });

  it("includes it for a PLATFORM_ADMIN, whose shell strips district branding", async () => {
    getAuthUser.mockResolvedValue({ role: "PLATFORM_ADMIN" });
    const data = await loadSettingsSnapshot({ withBrandLogo: true });
    expect(data!.brandLogo).toBe("data:image/png;base64,AAAA");
  });

  it("omits it for a page that never asked — the other settings pages", async () => {
    for (const role of ["SUPERUSER", "PLATFORM_ADMIN"]) {
      getAuthUser.mockResolvedValue({ role });
      expect(await loadSettingsSnapshot()).not.toHaveProperty("brandLogo");
    }
  });

  it("returns null for a role that may not read settings", async () => {
    getAuthUser.mockResolvedValue({ role: "ADMIN" });
    expect(await loadSettingsSnapshot({ withBrandLogo: true })).toBeNull();
  });
});
