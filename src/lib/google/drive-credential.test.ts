import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Which credential a district's Drive traffic actually resolves to.
 *
 * The whole point of this module is that `credentialForTenant` and
 * `driveCredentialAvailable` never disagree — the second exists only to answer
 * "would a Drive call for this district succeed" without duplicating the first
 * one's logic, and every call site now depends on that being true (the upload
 * UI self-gates on `driveCredentialAvailable`; the actual read/write calls
 * resolve `credentialForTenant`). A regression here is silent: nothing throws,
 * the UI just renders wrong or an upload picks the wrong identity.
 *
 * Mocked at the module boundary — `./tenant-service-account` and
 * `@/lib/settings` — rather than the control DB underneath them, same pattern
 * as `./drive-location.test.ts`.
 */

const serviceAccount = {
  getServiceAccountInfo: vi.fn(),
};
vi.mock("./tenant-service-account", async () => {
  const actual = await vi.importActual<typeof import("./tenant-service-account")>(
    "./tenant-service-account"
  );
  // isUsable is real — it's already covered by tenant-service-account.test.ts,
  // and re-implementing its truthiness rule here would let the two drift.
  return { getServiceAccountInfo: serviceAccount.getServiceAccountInfo, isUsable: actual.isUsable };
});

const settings = { getPlatformSetting: vi.fn() };
vi.mock("@/lib/settings", () => ({ getPlatformSetting: settings.getPlatformSetting }));

const { credentialForTenant, driveCredentialAvailable, PLATFORM_DRIVE } = await import(
  "./drive-credential"
);

const verified = {
  clientEmail: "district-a@boarddrive-123.iam.gserviceaccount.com",
  addedAt: "2026-08-08T00:00:00.000Z",
  verifiedAt: "2026-08-08T00:05:00.000Z",
  shareGroupEmail: null,
  shareGroupId: null,
};
const unverified = { ...verified, verifiedAt: null };

beforeEach(() => {
  serviceAccount.getServiceAccountInfo.mockReset();
  settings.getPlatformSetting.mockReset();
});

describe("credentialForTenant", () => {
  it("resolves to the district's own account once verified", async () => {
    serviceAccount.getServiceAccountInfo.mockResolvedValue(verified);
    expect(await credentialForTenant("tenant-a")).toEqual({
      kind: "tenant",
      tenantId: "tenant-a",
    });
  });

  it("falls back to the platform account for a key that is stored but unverified", async () => {
    // The district still has to add the account to their Shared Drive — an
    // unproven key must not start serving traffic.
    serviceAccount.getServiceAccountInfo.mockResolvedValue(unverified);
    expect(await credentialForTenant("tenant-a")).toEqual(PLATFORM_DRIVE);
  });

  it("falls back to the platform account for a district with no key of its own", async () => {
    serviceAccount.getServiceAccountInfo.mockResolvedValue(null);
    expect(await credentialForTenant("tenant-a")).toEqual(PLATFORM_DRIVE);
  });
});

describe("driveCredentialAvailable", () => {
  it("is true off a verified tenant key, without even checking the platform key", async () => {
    serviceAccount.getServiceAccountInfo.mockResolvedValue(verified);
    expect(await driveCredentialAvailable("tenant-a")).toBe(true);
    expect(settings.getPlatformSetting).not.toHaveBeenCalled();
  });

  it("falls back to the platform key for a tenant with no verified account", async () => {
    serviceAccount.getServiceAccountInfo.mockResolvedValue(unverified);
    settings.getPlatformSetting.mockResolvedValue("some-key-json");
    expect(await driveCredentialAvailable("tenant-a")).toBe(true);
  });

  it("is false when neither the tenant nor the platform has a usable key", async () => {
    serviceAccount.getServiceAccountInfo.mockResolvedValue(null);
    settings.getPlatformSetting.mockResolvedValue(null);
    expect(await driveCredentialAvailable("tenant-a")).toBe(false);
  });

  it("checks only the platform key when there is no tenant in view", async () => {
    settings.getPlatformSetting.mockResolvedValue("some-key-json");
    expect(await driveCredentialAvailable(null)).toBe(true);
    expect(serviceAccount.getServiceAccountInfo).not.toHaveBeenCalled();
  });
});
