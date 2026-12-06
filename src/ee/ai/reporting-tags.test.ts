import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const getTenantById = vi.fn();
const getTenantContext = vi.fn();

vi.mock("@/lib/tenant", () => ({
  getTenantById: (...args: unknown[]) => getTenantById(...args),
  getTenantContext: (...args: unknown[]) => getTenantContext(...args),
}));

const { buildGatewayReporting, sanitizeTag } = await import("./reporting-tags");
const { runWithAiUsageContext } = await import("@/lib/ai-usage-context");
const { AI_APP_TAG } = await import("@/lib/constants");

/** Tags come back as a flat list; look one up by its prefix. */
function tag(tags: string[], prefix: string): string | undefined {
  return tags.find((t) => t.startsWith(`${prefix}:`))?.slice(prefix.length + 1);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VERCEL_ENV", "production");
  getTenantContext.mockResolvedValue({ id: null, plan: "DEFAULT", slug: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sanitizeTag", () => {
  it("replaces characters outside the accepted set", () => {
    expect(sanitizeTag("tenant:Oak Park #3")).toBe("tenant:Oak-Park--3");
  });

  it("truncates to the gateway's 64-character limit", () => {
    const long = `tenant:${"a".repeat(200)}`;
    expect(sanitizeTag(long)).toHaveLength(64);
  });

  it("never returns an empty tag", () => {
    expect(sanitizeTag("!!!!".replace(/!/g, ""))).toBe("unattributed");
  });
});

describe("buildGatewayReporting", () => {
  it("attributes a request-context call from the tenant headers", async () => {
    getTenantContext.mockResolvedValue({ id: "tenant-1", plan: "PRO", slug: "lhs" });

    const { user, tags } = await buildGatewayReporting("item-summary");

    expect(user).toBe("tenant-1");
    expect(tag(tags, "tenant")).toBe("lhs");
    expect(tag(tags, "feature")).toBe("item-summary");
    expect(tag(tags, "plan")).toBe("PRO");
    expect(tag(tags, "env")).toBe("production");
    expect(tag(tags, "trigger")).toBe("request");
  });

  it("prefers an explicit context over the ambient headers", async () => {
    getTenantContext.mockResolvedValue({ id: "wrong", plan: "DEFAULT", slug: "wrong" });
    getTenantById.mockResolvedValue({ id: "tenant-2", slug: "oak-park", plan: "PRO" });

    const { user, tags } = await runWithAiUsageContext(
      { tenantId: "tenant-2", trigger: "workflow" },
      () => buildGatewayReporting("minutes", ["detail:legal"])
    );

    expect(user).toBe("tenant-2");
    expect(tag(tags, "tenant")).toBe("oak-park");
    expect(tag(tags, "trigger")).toBe("workflow");
    expect(tag(tags, "detail")).toBe("legal");
    expect(getTenantContext).not.toHaveBeenCalled();
  });

  it("does not file unresolvable spend under a real plan", async () => {
    // getTenantContext reports plan DEFAULT alongside a null id. Carrying that
    // through would overstate what DEFAULT districts cost — the exact question
    // this reporting exists to answer.
    getTenantContext.mockResolvedValue({ id: null, plan: "DEFAULT", slug: null });

    const { user, tags } = await buildGatewayReporting("help");

    expect(user).toBe("unattributed");
    expect(tag(tags, "tenant")).toBe("unattributed");
    expect(tag(tags, "plan")).toBe("unknown");
  });

  it("still returns tags when the registry lookup fails", async () => {
    getTenantById.mockRejectedValue(new Error("control DB down"));

    const { user, tags } = await runWithAiUsageContext(
      { tenantId: "tenant-3", trigger: "workflow" },
      () => buildGatewayReporting("board-brief")
    );

    // The tenant id is known from the context even when the registry is not
    // reachable, so spend still lands on the right district.
    expect(user).toBe("tenant-3");
    expect(tag(tags, "tenant")).toBe("unattributed");
    expect(tag(tags, "feature")).toBe("board-brief");
  });

  it("stays within the gateway's tag ceiling", async () => {
    getTenantContext.mockResolvedValue({ id: "tenant-1", plan: "PRO", slug: "lhs" });

    const { tags } = await buildGatewayReporting(
      "minutes",
      Array.from({ length: 20 }, (_, i) => `extra${i}:x`)
    );

    expect(tags.length).toBeLessThanOrEqual(10);
    expect(tags.every((t) => t.length >= 1 && t.length <= 64)).toBe(true);
  });

  it("always stamps the app tag, even when the tag list is truncated", async () => {
    // The usage report is scoped to the whole Vercel team, so this tag is the
    // only thing separating our spend from anything else on that gateway. A
    // request that loses it to the 10-tag cap would vanish from the panel —
    // hence first in the list, and asserted here.
    getTenantContext.mockResolvedValue({ id: "tenant-1", plan: "PRO", slug: "lhs" });

    const { tags } = await buildGatewayReporting(
      "minutes",
      Array.from({ length: 20 }, (_, i) => `extra${i}:x`)
    );

    expect(tags).toContain(AI_APP_TAG);
  });

  it("stamps the app tag on an unattributed call too", async () => {
    getTenantContext.mockResolvedValue({ id: null, plan: "DEFAULT", slug: null });

    const { tags } = await buildGatewayReporting("help");

    expect(tags).toContain(AI_APP_TAG);
  });
});
