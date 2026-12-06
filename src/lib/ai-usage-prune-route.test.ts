import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/cron/ai-usage-prune — deletes each district's daily AI counters
 * older than AI_USAGE_KEEP_DAYS. It deletes, so what matters is the cutoff
 * (90 days back, nothing newer), the secret, and that one district's failure
 * does not stop the rest of the fleet.
 */

const { state } = vi.hoisted(() => ({
  state: {
    tenants: [] as string[],
    failing: new Set<string>(),
    cutoffs: {} as Record<string, string>,
  },
}));

vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({
    query: { tenants: { findMany: async () => state.tenants.map((id) => ({ id })) } },
  }),
}));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async (tenantId: string) => {
    if (state.failing.has(tenantId)) throw new Error("connection reset");
    return {
      delete: () => ({
        // The route's only condition is `day < cutoff`; record the cutoff.
        where: async (cond: { queryChunks?: unknown[] }) => {
          const chunks = (cond?.queryChunks ?? []) as Array<{ value?: unknown }>;
          const literal = chunks.find((c) => typeof (c as { value?: unknown })?.value === "string");
          state.cutoffs[tenantId] = String((literal as { value?: unknown })?.value ?? "");
        },
      }),
    };
  },
}));

function get(auth?: string) {
  return new Request("http://localhost/api/cron/ai-usage-prune", {
    headers: auth ? { authorization: auth } : {},
  }) as unknown as import("next/server").NextRequest;
}

beforeEach(() => {
  process.env.CRON_SECRET = "s3cret";
  state.tenants = [];
  state.failing = new Set();
  state.cutoffs = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/cron/ai-usage-prune", () => {
  it("rejects a call without the cron secret", async () => {
    const { GET } = await import("@/app/api/cron/ai-usage-prune/route");
    expect((await GET(get())).status).toBe(401);
    expect((await GET(get("Bearer wrong"))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await GET(get("Bearer "))).status).toBe(401);
  });

  it("prunes every district and keeps going past one that fails", async () => {
    state.tenants = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"];
    state.failing = new Set(["t3"]);
    const { GET } = await import("@/app/api/cron/ai-usage-prune/route");
    const res = await GET(get("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ pruned: 6, failed: 1 });
    expect(Object.keys(state.cutoffs).sort()).toEqual(["t1", "t2", "t4", "t5", "t6", "t7"]);
  });
});

describe("pruneAiUsageCounters", () => {
  it("defaults to a 90-day cutoff", async () => {
    const { pruneAiUsageCounters, AI_USAGE_KEEP_DAYS } = await import("@/lib/ai-quota");
    expect(AI_USAGE_KEEP_DAYS).toBe(90);
    const expected = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    expect(await pruneAiUsageCounters("t9")).toBe(true);
    expect(state.cutoffs.t9).toBe(expected);
  });
});
