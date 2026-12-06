import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(async (_name: string, _ctx?: unknown) => true),
  getAttachmentConsentMode: vi.fn(async (_tenantId?: string | null) => "always" as "ask" | "always" | "never"),
  getTenantById: vi.fn(async (_id: string) => ({ plan: "PRO" }) as { plan: string } | null),
}));

vi.mock("@/lib/features-server", () => ({ featureEnabled: m.featureEnabled }));
vi.mock("@/lib/ai-settings", () => ({ getAttachmentConsentMode: m.getAttachmentConsentMode }));
vi.mock("@/lib/tenant", () => ({ getTenantById: m.getTenantById }));

const { decideAttachmentAi, resolveAttachmentAiEligibility } = await import("./ai-eligibility");

const base = { featureOn: true, mode: "always" as const, sectionPrivate: false, itemPrivate: false };

describe("decideAttachmentAi", () => {
  it("allows 'always' on public content, and nothing else", () => {
    expect(decideAttachmentAi(base)).toEqual({ allowed: true });
  });

  it("does not treat 'ask' as consent — there is no one to ask", () => {
    expect(decideAttachmentAi({ ...base, mode: "ask" })).toEqual({ allowed: false, reason: "consent_mode" });
  });

  it("honours 'never'", () => {
    expect(decideAttachmentAi({ ...base, mode: "never" })).toEqual({ allowed: false, reason: "consent_mode" });
  });

  it("never covers closed-session content, in a private section or a private item", () => {
    expect(decideAttachmentAi({ ...base, sectionPrivate: true })).toEqual({ allowed: false, reason: "private_content" });
    expect(decideAttachmentAi({ ...base, itemPrivate: true })).toEqual({ allowed: false, reason: "private_content" });
  });

  it("needs the capability on, whatever the mode says", () => {
    expect(decideAttachmentAi({ ...base, featureOn: false })).toEqual({ allowed: false, reason: "feature_off" });
  });
});

describe("resolveAttachmentAiEligibility", () => {
  const ctx = { tenantId: "t1", plan: "PRO" as const, sectionPrivate: false, itemPrivate: false };

  beforeEach(() => {
    vi.clearAllMocks();
    m.featureEnabled.mockResolvedValue(true);
    m.getAttachmentConsentMode.mockResolvedValue("always");
    m.getTenantById.mockResolvedValue({ plan: "PRO" });
  });

  it("reads both settings for THIS district, not the request's", async () => {
    await expect(resolveAttachmentAiEligibility(ctx)).resolves.toEqual({ allowed: true });
    expect(m.featureEnabled).toHaveBeenCalledWith("aiAttachmentSummaryEnabled", { tenantId: "t1", plan: "PRO" });
    expect(m.getAttachmentConsentMode).toHaveBeenCalledWith("t1");
  });

  it("asks about the capability the caller names, so description and summary gate independently", async () => {
    await resolveAttachmentAiEligibility({ ...ctx, capability: "aiFileDescriptionEnabled" });
    expect(m.featureEnabled).toHaveBeenLastCalledWith("aiFileDescriptionEnabled", { tenantId: "t1", plan: "PRO" });

    m.featureEnabled.mockImplementation(async (name: string) => name === "aiFileDescriptionEnabled");
    await expect(
      resolveAttachmentAiEligibility({ ...ctx, capability: "aiAttachmentSummaryEnabled" })
    ).resolves.toEqual({ allowed: false, reason: "feature_off" });
  });

  it("treats a list of capabilities as any-of: the one name/description call serves both", async () => {
    const both = ["aiFileDescriptionEnabled", "aiFileRenameEnabled"] as const;
    m.featureEnabled.mockImplementation(async (name: string) => name === "aiFileRenameEnabled");
    await expect(resolveAttachmentAiEligibility({ ...ctx, capability: both })).resolves.toEqual({ allowed: true });
    m.featureEnabled.mockResolvedValue(false);
    await expect(resolveAttachmentAiEligibility({ ...ctx, capability: both })).resolves.toEqual({
      allowed: false,
      reason: "feature_off",
    });
  });

  it("looks the plan up when the caller has none (the background job)", async () => {
    m.getTenantById.mockResolvedValue({ plan: "PRO" });
    await resolveAttachmentAiEligibility({ tenantId: "t1", sectionPrivate: false, itemPrivate: false });
    expect(m.getTenantById).toHaveBeenCalledWith("t1");
    expect(m.featureEnabled).toHaveBeenCalledWith("aiAttachmentSummaryEnabled", { tenantId: "t1", plan: "PRO" });
  });

  it("says no for a district it cannot find", async () => {
    m.getTenantById.mockResolvedValue(null);
    await expect(
      resolveAttachmentAiEligibility({ tenantId: "gone", sectionPrivate: false, itemPrivate: false })
    ).resolves.toEqual({ allowed: false, reason: "unavailable" });
  });

  it("fails closed when a setting cannot be read", async () => {
    m.getAttachmentConsentMode.mockRejectedValue(new Error("settings down"));
    await expect(resolveAttachmentAiEligibility(ctx)).resolves.toEqual({ allowed: false, reason: "unavailable" });
  });

  it("says no when the district has turned attachment AI off", async () => {
    m.featureEnabled.mockResolvedValue(false);
    await expect(resolveAttachmentAiEligibility(ctx)).resolves.toEqual({ allowed: false, reason: "feature_off" });
  });
});
