import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The quota's job is to hold a spend ceiling across serverless instances, so
 * the behaviours worth pinning down are the ones that decide whether a request
 * costs money: where the boundary sits, what a missing counter does, and what
 * the disable switch does.
 *
 * The database and settings layers are mocked — this exercises the decision
 * logic, not Postgres's upsert, which is the driver's job to get right.
 */

interface UpsertRow { day: string; bucket: string; count: number }
interface UpsertConfig { target: unknown; set: Record<string, unknown> }

const returning = vi.fn();
const onConflictDoUpdate = vi.fn((_cfg: UpsertConfig) => ({ returning }));
const values = vi.fn((_row: UpsertRow) => ({ onConflictDoUpdate }));
const insert = vi.fn(() => ({ values }));
const where = vi.fn();
const del = vi.fn(() => ({ where }));

const getTenantDb = vi.fn(async () => ({ insert, delete: del }));
const getTenantSetting = vi.fn(async () => null as string | null);

vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: (...a: unknown[]) => getTenantDb(...(a as [])) }));
vi.mock("@/lib/settings", () => ({
  getTenantSetting: (...a: unknown[]) => getTenantSetting(...(a as [])),
}));
let tenantPlan = "DEFAULT";
vi.mock("@/lib/tenant", () => ({
  getTenantId: async () => "tenant-1",
  getTenantById: async () => ({ plan: tenantPlan }),
}));

const { capForPlan, consumeAiQuota } = await import("./ai-quota");
const { AI_DAILY_REQUEST_LIMIT_DEFAULT, AI_DAILY_REQUEST_LIMIT_FREE } = await import("./constants");

beforeEach(() => {
  vi.clearAllMocks();
  getTenantSetting.mockResolvedValue(null);
  tenantPlan = "DEFAULT";
});

/** Make the atomic upsert report `count` as the post-increment value. */
function counterReturns(count: number) {
  returning.mockResolvedValue([{ count }]);
}

describe("consumeAiQuota", () => {
  it("allows a request that lands exactly on the limit", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(10);
    const r = await consumeAiQuota("tenant-1");
    expect(r).toMatchObject({ allowed: true, count: 10, limit: 10 });
  });

  it("refuses the first request past the limit", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(11);
    const r = await consumeAiQuota("tenant-1");
    expect(r.allowed).toBe(false);
  });

  it("falls back to the default limit when unset", async () => {
    counterReturns(1);
    const r = await consumeAiQuota("tenant-1");
    expect(r.limit).toBe(AI_DAILY_REQUEST_LIMIT_DEFAULT);
  });

  it.each([["not-a-number"], ["-5"], [""]])(
    "ignores the malformed limit %j and uses the default",
    async (raw) => {
      getTenantSetting.mockResolvedValue(raw);
      counterReturns(1);
      const r = await consumeAiQuota("tenant-1");
      expect(r.limit).toBe(AI_DAILY_REQUEST_LIMIT_DEFAULT);
    }
  );

  it("treats 0 as disabled and does not touch the counter", async () => {
    getTenantSetting.mockResolvedValue("0");
    const r = await consumeAiQuota("tenant-1");
    expect(r).toMatchObject({ allowed: true, limit: 0 });
    expect(insert).not.toHaveBeenCalled();
  });

  it("fails OPEN when the counter is unreachable", async () => {
    // Taking a district's AI tools offline because one query failed would be a
    // worse outcome than briefly not counting.
    getTenantSetting.mockResolvedValue("10");
    returning.mockRejectedValue(new Error("connection refused"));
    const r = await consumeAiQuota("tenant-1");
    expect(r.allowed).toBe(true);
  });

  it("increments rather than overwriting, so concurrent callers accumulate", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(3);
    await consumeAiQuota("tenant-1");
    // The increment has to happen inside the statement; a read-then-write in
    // application code is exactly the race this is meant to survive.
    const cfg = onConflictDoUpdate.mock.calls[0]?.[0];
    expect(cfg?.set.count).toBeDefined();
    expect(String(cfg?.set.count)).not.toBe("1");
  });

  it("keys the row on the UTC day", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(1);
    await consumeAiQuota("tenant-1");
    const row = values.mock.calls[0]?.[0];
    expect(row?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(row?.day).toBe(new Date().toISOString().slice(0, 10));
    expect(row?.bucket).toBe("ai");
  });
});

describe("consumeAiQuota units", () => {
  it("counts one unit per model call, so a two-call action passes units: 2", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(3);
    const r = await consumeAiQuota("tenant-1", undefined, 2);
    expect(r).toEqual({ allowed: true, count: 3, limit: 10 });
    expect(values.mock.calls[0][0].count).toBe(2);
  });

  it("refuses when the units carry the count past the limit", async () => {
    getTenantSetting.mockResolvedValue("10");
    counterReturns(11);
    const r = await consumeAiQuota("tenant-1", undefined, 2);
    expect(r.allowed).toBe(false);
  });
});

describe("the FREE ceiling", () => {
  it("holds FREE below the paid default", () => {
    expect(AI_DAILY_REQUEST_LIMIT_FREE).toBeLessThan(AI_DAILY_REQUEST_LIMIT_DEFAULT);
    expect(capForPlan(AI_DAILY_REQUEST_LIMIT_DEFAULT, "FREE")).toBe(AI_DAILY_REQUEST_LIMIT_FREE);
  });

  it("cannot be raised or disabled by an override on FREE", () => {
    expect(capForPlan(10_000, "FREE")).toBe(AI_DAILY_REQUEST_LIMIT_FREE);
    // 0 means "no cap" for a paid district; it does not reach FREE.
    expect(capForPlan(0, "FREE")).toBe(AI_DAILY_REQUEST_LIMIT_FREE);
    // A lower override still wins.
    expect(capForPlan(20, "FREE")).toBe(20);
  });

  it("leaves every paid plan's limit alone", () => {
    for (const plan of ["CORE", "CORE_PRO", "CORE_PORTAL_PRO", "PRO", undefined]) {
      expect(capForPlan(500, plan), String(plan)).toBe(500);
      expect(capForPlan(0, plan), String(plan)).toBe(0);
    }
  });

  it("refuses a FREE district past its ceiling", async () => {
    tenantPlan = "FREE";
    returning.mockResolvedValue([{ count: AI_DAILY_REQUEST_LIMIT_FREE + 1 }]);
    const result = await consumeAiQuota("tenant-1");
    expect(result.limit).toBe(AI_DAILY_REQUEST_LIMIT_FREE);
    expect(result.allowed).toBe(false);
  });
});
