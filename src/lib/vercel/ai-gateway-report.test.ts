import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const getPlatformSetting = vi.fn();

vi.mock("@/lib/settings", () => ({
  getPlatformSetting: (...args: unknown[]) => getPlatformSetting(...args),
}));

const { monthRanges, fetchPeriodUsage, GatewayReportError } = await import(
  "./ai-gateway-report"
);
const { AI_APP_TAG } = await import("@/lib/constants");

/** Reply to the `group_by=user` call with one body and the `tag` call with another. */
function mockReports(byUser: unknown, byTag: unknown, status = 200) {
  return vi.fn(async (url: string) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => (url.includes("group_by=user") ? byUser : byTag),
    text: async () => "",
  })) as unknown as typeof fetch;
}

const PERIOD = { month: "2026-08", start: "2026-08-01", end: "2026-08-22" };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("monthRanges", () => {
  it("bounds the current month at today, not at month end", () => {
    const [current] = monthRanges(new Date("2026-08-22T00:00:00Z"));
    expect(current).toEqual({ month: "2026-08", start: "2026-08-01", end: "2026-08-22" });
  });

  it("returns whole prior months, newest first", () => {
    const [, prior] = monthRanges(new Date("2026-08-22T00:00:00Z"));
    expect(prior).toEqual({ month: "2026-07", start: "2026-07-01", end: "2026-07-31" });
  });

  it("crosses a year boundary", () => {
    const [, prior] = monthRanges(new Date("2026-01-09T00:00:00Z"));
    expect(prior).toEqual({ month: "2025-12", start: "2025-12-01", end: "2025-12-31" });
  });

  it("gets February in a leap year right", () => {
    const [, prior] = monthRanges(new Date("2028-03-05T00:00:00Z"));
    expect(prior.end).toBe("2028-02-29");
  });
});

describe("fetchPeriodUsage", () => {
  it("normalizes rows and strips the feature prefix", async () => {
    vi.stubGlobal(
      "fetch",
      mockReports(
        { data: [{ user: "tenant-1", total_cost: 1.5, input_tokens: 100, output_tokens: 20, request_count: 3 }] },
        { data: [{ tag: "feature:minutes", total_cost: 1.5, request_count: 3 }] }
      )
    );

    const usage = await fetchPeriodUsage(PERIOD, "key");

    expect(usage.byTenant).toEqual([
      { key: "tenant-1", totalCostUsd: 1.5, inputTokens: 100, outputTokens: 20, requestCount: 3 },
    ]);
    expect(usage.byFeature[0].key).toBe("minutes");
  });

  it("drops non-feature tags so the breakdown does not double-count", async () => {
    // Grouping by tag counts a request under every tag it carries. Only the
    // `feature:` namespace partitions spend — one such tag per request.
    vi.stubGlobal(
      "fetch",
      mockReports(
        { data: [{ user: "tenant-1", total_cost: 2, request_count: 2 }] },
        {
          data: [
            { tag: "feature:minutes", total_cost: 2, request_count: 2 },
            { tag: "tenant:lhs", total_cost: 2, request_count: 2 },
            { tag: "plan:PRO", total_cost: 2, request_count: 2 },
            { tag: "env:production", total_cost: 2, request_count: 2 },
          ],
        }
      )
    );

    const usage = await fetchPeriodUsage(PERIOD, "key");

    expect(usage.byFeature).toHaveLength(1);
    const featureTotal = usage.byFeature.reduce((s, r) => s + r.totalCostUsd, 0);
    const tenantTotal = usage.byTenant.reduce((s, r) => s + r.totalCostUsd, 0);
    expect(featureTotal).toBe(tenantTotal);
  });

  it("accepts a bare array envelope and string metrics", async () => {
    vi.stubGlobal(
      "fetch",
      mockReports(
        [{ user: "tenant-1", total_cost: "0.0125", request_count: "7" }],
        []
      )
    );

    const usage = await fetchPeriodUsage(PERIOD, "key");

    expect(usage.byTenant[0].totalCostUsd).toBeCloseTo(0.0125);
    expect(usage.byTenant[0].requestCount).toBe(7);
  });

  it("sorts features by cost, descending", async () => {
    vi.stubGlobal(
      "fetch",
      mockReports([], {
        data: [
          { tag: "feature:help", total_cost: 0.01 },
          { tag: "feature:minutes", total_cost: 4.2 },
          { tag: "feature:item-summary", total_cost: 0.3 },
        ],
      })
    );

    const usage = await fetchPeriodUsage(PERIOD, "key");

    expect(usage.byFeature.map((f) => f.key)).toEqual(["minutes", "item-summary", "help"]);
  });

  it("filters every query to this app", async () => {
    // Without this the report covers the whole Vercel team, and any other app
    // sharing the gateway is billed to our districts.
    const fetchMock = mockReports([], []);
    vi.stubGlobal("fetch", fetchMock);

    await fetchPeriodUsage(PERIOD, "key");

    const urls = (fetchMock as unknown as { mock: { calls: string[][] } }).mock.calls.map(
      (c) => c[0]
    );
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url).toContain(`tags=${encodeURIComponent(AI_APP_TAG)}`);
    }
  });

  it("explains a 403 as the plan gate rather than a permissions bug", async () => {
    vi.stubGlobal("fetch", mockReports([], [], 403));

    await expect(fetchPeriodUsage(PERIOD, "key")).rejects.toThrow(GatewayReportError);
    await expect(fetchPeriodUsage(PERIOD, "key")).rejects.toThrow(/Pro and Enterprise/);
  });

  it("raises a clear error on an unrecognized response", async () => {
    vi.stubGlobal("fetch", mockReports({ unexpected: true }, { unexpected: true }));

    await expect(fetchPeriodUsage(PERIOD, "key")).rejects.toThrow(/unrecognized/);
  });
});
