import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/cron/storage-orphans — the daily sweep of each district's bucket.
 *
 * It deletes, so the property that matters is what it refuses to delete: an
 * object a row still claims, an object younger than a day, and anything in a
 * district whose in-use lookup failed. One district's failure must not stop
 * the rest of the fleet being swept.
 */

const DAY = 24 * 60 * 60 * 1000;

const { state } = vi.hoisted(() => ({
  state: {
    tenants: [] as string[],
    objects: {} as Record<string, { key: string; uploadedAt: Date }[]>,
    claimed: {} as Record<string, string[]>,
    failLookup: new Set<string>(),
    deleted: [] as string[],
  },
}));

vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({
    query: { tenants: { findMany: async () => state.tenants.map((id) => ({ id })) } },
  }),
}));
vi.mock("@/lib/storage/tenant-store", () => ({
  tenantHostedStorageAvailable: async () => true,
  tenantStore: async (tenantId: string) => ({
    listPrefix: async () => state.objects[tenantId] ?? [],
    delete: async (key: string) => {
      state.deleted.push(key);
    },
  }),
}));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async (tenantId: string) => {
    // Every HOSTED_KEY_SOURCES query resolves to this district's claimed keys;
    // the route only reads storageKey off each row.
    const rows = async () => {
      if (state.failLookup.has(tenantId)) throw new Error("connection reset");
      return (state.claimed[tenantId] ?? []).map((storageKey) => ({ storageKey }));
    };
    return { select: () => ({ from: () => ({ where: rows }) }) };
  },
}));

function get(auth?: string) {
  return new Request("http://localhost/api/cron/storage-orphans", {
    headers: auth ? { authorization: auth } : {},
  }) as unknown as import("next/server").NextRequest;
}

const old = (key: string) => ({ key, uploadedAt: new Date(Date.now() - 2 * DAY) });
const fresh = (key: string) => ({ key, uploadedAt: new Date(Date.now() - 60 * 1000) });

beforeEach(() => {
  process.env.CRON_SECRET = "s3cret";
  state.tenants = [];
  state.objects = {};
  state.claimed = {};
  state.failLookup = new Set();
  state.deleted = [];
});

describe("GET /api/cron/storage-orphans", () => {
  it("rejects a call without the cron secret", async () => {
    const { GET } = await import("@/app/api/cron/storage-orphans/route");
    expect((await GET(get())).status).toBe(401);
    expect((await GET(get("Bearer wrong"))).status).toBe(401);
  });

  it("rejects every call when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    const { GET } = await import("@/app/api/cron/storage-orphans/route");
    expect((await GET(get("Bearer "))).status).toBe(401);
  });

  it("deletes only stale objects no row claims", async () => {
    state.tenants = ["t1"];
    state.objects.t1 = [old("orphan"), old("claimed"), fresh("in-flight")];
    state.claimed.t1 = ["claimed"];
    const { GET } = await import("@/app/api/cron/storage-orphans/route");
    const res = await GET(get("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["orphan"]);
  });

  it("skips a district whose in-use lookup fails and still sweeps the rest", async () => {
    state.tenants = ["t1", "t2"];
    state.objects.t1 = [old("t1-object")];
    state.objects.t2 = [old("t2-orphan")];
    state.failLookup.add("t1");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/cron/storage-orphans/route");
    const res = await GET(get("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(["t2-orphan"]);
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("[/api/cron/storage-orphans] in-use lookup failed for t1"),
      expect.any(Error)
    );
    errors.mockRestore();
  });
});
