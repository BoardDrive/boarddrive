import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getTenantSetting: vi.fn(async (_key: string, _tenantId: string) => null as string | null),
  getTenantId: vi.fn(async () => "t1" as string | null),
}));

vi.mock("@/lib/settings", () => ({ getTenantSetting: m.getTenantSetting }));
vi.mock("@/lib/tenant", () => ({ getTenantId: m.getTenantId }));

const { getAttachmentConsentMode } = await import("./ai-settings");

beforeEach(() => {
  vi.clearAllMocks();
  m.getTenantSetting.mockResolvedValue(null);
  m.getTenantId.mockResolvedValue("t1");
});

describe("getAttachmentConsentMode", () => {
  it("defaults to always when the district never chose", async () => {
    await expect(getAttachmentConsentMode("t1")).resolves.toBe("always");
  });

  it("honours an explicit ask or never", async () => {
    m.getTenantSetting.mockResolvedValue("ask");
    await expect(getAttachmentConsentMode("t1")).resolves.toBe("ask");
    m.getTenantSetting.mockResolvedValue("never");
    await expect(getAttachmentConsentMode("t1")).resolves.toBe("never");
  });

  it("treats an unrecognised stored value as the default, not as a choice", async () => {
    m.getTenantSetting.mockResolvedValue("sometimes");
    await expect(getAttachmentConsentMode("t1")).resolves.toBe("always");
  });

  it("does not depend on the plan — every plan chooses for itself", async () => {
    // No plan lookup exists any more: the answer comes from the setting alone.
    m.getTenantSetting.mockResolvedValue("never");
    await expect(getAttachmentConsentMode("free-tenant")).resolves.toBe("never");
  });

  it("stays ask when no district can be resolved", async () => {
    m.getTenantId.mockResolvedValue(null);
    await expect(getAttachmentConsentMode()).resolves.toBe("ask");
    expect(m.getTenantSetting).not.toHaveBeenCalled();
  });
});
