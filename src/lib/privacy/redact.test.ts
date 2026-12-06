import { describe, it, expect, vi, beforeEach } from "vitest";

const getTenantDb = vi.fn();
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: (ref?: string) => getTenantDb(ref) }));
vi.mock("@/lib/settings", () => ({ getPlatformSetting: async () => null }));

import { redactPii } from "./redact";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";

const ROSTER_DB = {
  query: { users: { findMany: async () => [{ name: "Dana Whitfield" }] } },
};

describe("redactPii roster allow-list", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("PII_NER_URL", "");
    getTenantDb.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("reads the roster for the workflow step's tenant, so board names survive", async () => {
    // A workflow step has no request headers: only an explicit id resolves.
    getTenantDb.mockImplementation(async (ref?: string) => {
      if (ref !== "tenant-1") throw new Error("No tenant context");
      return ROSTER_DB;
    });

    const out = await runWithAiUsageContext({ tenantId: "tenant-1", trigger: "workflow" }, () =>
      redactPii("Superintendent Dana Whitfield met Jennifer Smith.")
    );

    expect(getTenantDb).toHaveBeenCalledWith("tenant-1");
    expect(out).toContain("Dana Whitfield");
    expect(out).not.toContain("Jennifer Smith");
  });

  it("still resolves from the request when no step context is set", async () => {
    getTenantDb.mockResolvedValue(ROSTER_DB);

    const out = await redactPii("Superintendent Dana Whitfield met Jennifer Smith.");

    expect(getTenantDb).toHaveBeenCalledWith(undefined);
    expect(out).toContain("Dana Whitfield");
  });

  it("reads a district's roster once for many redactions, and per district", async () => {
    const reads = { a: 0, b: 0 };
    const dbA = { query: { users: { findMany: async () => { reads.a++; return [{ name: "Dana Whitfield" }]; } } } };
    const dbB = { query: { users: { findMany: async () => { reads.b++; return [{ name: "Ellery Marcus" }]; } } } };
    getTenantDb.mockImplementation(async (ref?: string) => (ref === "b" ? dbB : dbA));

    const outs = await Promise.all([
      redactPii("Dana Whitfield met Jennifer Smith.", "a"),
      redactPii("Dana Whitfield met Jennifer Smith.", "a"),
      redactPii("Dana Whitfield met Jennifer Smith.", "a"),
      redactPii("Ellery Marcus met Dana Whitfield.", "b"),
    ]);

    expect(reads).toEqual({ a: 1, b: 1 });
    expect(outs[0]).toContain("Dana Whitfield");
    // District b's roster does not carry district a's names.
    expect(outs[3]).toContain("Ellery Marcus");
    expect(outs[3]).not.toContain("Dana Whitfield");
  });

  it("over-redacts rather than failing when no roster can be read", async () => {
    getTenantDb.mockRejectedValue(new Error("No tenant context"));

    const out = await redactPii("Superintendent Dana Whitfield met Jennifer Smith.");

    expect(out).not.toContain("Jennifer Smith");
    expect(out).not.toContain("Dana Whitfield");
  });
});
