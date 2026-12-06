import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * A recorded share group is not a group that exists.
 *
 * One district's did not. The record named `{slug}@share.boarddrive.com`, the
 * Workspace had no such group, and every surface that hands out a share
 * address read the record and stopped there — so the district was asked to
 * grant a Drive permission to an address Google cannot resolve. Drive answers
 * that as "there is no Google account associated with this email address",
 * which reads as a problem with THEIR Workspace.
 *
 * The product then had no way out: "Create share group" was gated on the
 * record being EMPTY, in the UI and in `provisionTenantShareGroupOnly` alike,
 * so the one district that needed a group made had the button hidden and the
 * API silently no-op. Both now go through `ensureTenantShareGroup`, which asks
 * Google rather than the record.
 *
 * The tri-state is the load-bearing part. `shareGroupExists` answers `null`
 * when it could not tell — a 403 on the Admin SDK, a quota refusal — and a
 * repair off the back of that would mint a SECOND address while the first is
 * the one already on the district's Shared Drive. Only a definite `false`
 * repairs.
 */

const TENANT_EMAIL = "bd-cedar73@boarddrive-platform.iam.gserviceaccount.com";
const GROUP_EMAIL = "cedar73@share.boarddrive.com";

const getServiceAccountInfo = vi.fn();
const setShareGroupMetadata = vi.fn();
const provisionTenantShareGroup = vi.fn();
const shareGroupExists = vi.fn();
const workspaceGroupsConfigured = vi.fn();

vi.mock("@googleapis/iam", () => ({
  iam: () => ({ projects: { serviceAccounts: { create: vi.fn(), delete: vi.fn(), keys: { create: vi.fn() } } } }),
}));
vi.mock("./credentials", () => ({
  getCloudPlatformAuth: async () => ({}),
  clearAuthCache: vi.fn(),
}));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: vi.fn().mockResolvedValue(null),
  getTenantSetting: vi.fn().mockResolvedValue(null),
}));
vi.mock("./tenant-service-account", () => ({
  setServiceAccount: vi.fn(),
  setFederatedServiceAccount: vi.fn(),
  setShareGroupMetadata: (...args: unknown[]) => setShareGroupMetadata(...args),
  getServiceAccountInfo: (...args: unknown[]) => getServiceAccountInfo(...args),
  getServiceAccountKey: vi.fn(),
  getServiceAccountInstallId: vi.fn().mockResolvedValue("install-1"),
  getShareGroupMetadata: vi.fn(),
  markVerified: vi.fn(),
}));
vi.mock("./tenant-drive-probe", () => ({
  proveTenantDriveAccess: vi.fn(),
  waitForTenantCredential: vi.fn(),
}));
vi.mock("./workspace-groups", () => ({
  provisionTenantShareGroup: (...args: unknown[]) => provisionTenantShareGroup(...args),
  deleteTenantShareGroup: vi.fn(),
  workspaceGroupsConfigured: (...args: unknown[]) => workspaceGroupsConfigured(...args),
  shareGroupExists: (...args: unknown[]) => shareGroupExists(...args),
}));

const { ensureTenantShareGroup, provisionTenantShareGroupOnly } = await import(
  "./tenant-service-account-provisioning"
);

const WITH_GROUP = {
  clientEmail: TENANT_EMAIL,
  addedAt: "now",
  verifiedAt: null,
  shareGroupEmail: GROUP_EMAIL,
  shareGroupId: "gid-1",
  federated: false,
};
const WITHOUT_GROUP = { ...WITH_GROUP, shareGroupEmail: null, shareGroupId: null };

beforeEach(() => {
  getServiceAccountInfo.mockReset();
  setShareGroupMetadata.mockReset();
  provisionTenantShareGroup.mockReset();
  shareGroupExists.mockReset();
  workspaceGroupsConfigured.mockReset();

  workspaceGroupsConfigured.mockResolvedValue(true);
  setShareGroupMetadata.mockResolvedValue(true);
  provisionTenantShareGroup.mockResolvedValue({
    shareGroupEmail: GROUP_EMAIL,
    shareGroupId: "gid-2",
  });
});

describe("ensureTenantShareGroup", () => {
  it("recreates a group the record names but Workspace does not have", async () => {
    // The cedar73 state, exactly.
    getServiceAccountInfo.mockResolvedValue(WITH_GROUP);
    shareGroupExists.mockResolvedValue(false);

    const result = await ensureTenantShareGroup("tenant-1", "cedar73");

    expect(provisionTenantShareGroup).toHaveBeenCalledWith("cedar73", TENANT_EMAIL);
    expect(setShareGroupMetadata).toHaveBeenCalledWith(
      "tenant-1",
      GROUP_EMAIL,
      "gid-2",
      "install-1"
    );
    expect(result).toEqual({ shareGroupEmail: GROUP_EMAIL, repaired: true });
  });

  it("leaves a group that exists alone", async () => {
    getServiceAccountInfo.mockResolvedValue(WITH_GROUP);
    shareGroupExists.mockResolvedValue(true);

    const result = await ensureTenantShareGroup("tenant-1", "cedar73");

    expect(provisionTenantShareGroup).not.toHaveBeenCalled();
    expect(setShareGroupMetadata).not.toHaveBeenCalled();
    expect(result).toEqual({ shareGroupEmail: GROUP_EMAIL, repaired: false });
  });

  it("does NOT repair when it could not tell whether the group exists", async () => {
    // The dangerous case. A 403 on the Admin SDK is not evidence of anything,
    // and recreating on it would hand the district an address that is not the
    // one already granted on their Shared Drive.
    getServiceAccountInfo.mockResolvedValue(WITH_GROUP);
    shareGroupExists.mockResolvedValue(null);

    const result = await ensureTenantShareGroup("tenant-1", "cedar73");

    expect(provisionTenantShareGroup).not.toHaveBeenCalled();
    expect(result).toEqual({ shareGroupEmail: GROUP_EMAIL, repaired: false });
  });

  it("creates one for a district that has none, without asking Google first", async () => {
    getServiceAccountInfo.mockResolvedValue(WITHOUT_GROUP);

    const result = await ensureTenantShareGroup("tenant-1", "cedar73");

    expect(shareGroupExists).not.toHaveBeenCalled();
    expect(result).toEqual({ shareGroupEmail: GROUP_EMAIL, repaired: false });
  });

  it("does nothing when Workspace groups are not configured", async () => {
    workspaceGroupsConfigured.mockResolvedValue(false);
    getServiceAccountInfo.mockResolvedValue(WITH_GROUP);

    expect(await ensureTenantShareGroup("tenant-1", "cedar73")).toBeNull();
    expect(shareGroupExists).not.toHaveBeenCalled();
    expect(provisionTenantShareGroup).not.toHaveBeenCalled();
  });

  it("does nothing for a district with no service account to put in the group", async () => {
    getServiceAccountInfo.mockResolvedValue(null);
    expect(await ensureTenantShareGroup("tenant-1", "cedar73")).toBeNull();
    expect(provisionTenantShareGroup).not.toHaveBeenCalled();
  });

  it("names the group from the CURRENT slug, correcting a stale record", async () => {
    getServiceAccountInfo.mockResolvedValue({
      ...WITH_GROUP,
      shareGroupEmail: "old-slug@share.boarddrive.com",
    });
    shareGroupExists.mockResolvedValue(false);
    provisionTenantShareGroup.mockResolvedValue({
      shareGroupEmail: GROUP_EMAIL,
      shareGroupId: "gid-2",
    });

    const result = await ensureTenantShareGroup("tenant-1", "cedar73");

    expect(provisionTenantShareGroup).toHaveBeenCalledWith("cedar73", TENANT_EMAIL);
    expect(result?.shareGroupEmail).toBe(GROUP_EMAIL);
  });
});

describe("provisionTenantShareGroupOnly", () => {
  it("repairs a missing group instead of reporting the stored address back", async () => {
    // The old body returned early on any stored shareGroupEmail, so the
    // platform button and the backfill script both answered "already has one"
    // for the district whose group was gone.
    getServiceAccountInfo.mockResolvedValue(WITH_GROUP);
    shareGroupExists.mockResolvedValue(false);

    expect(await provisionTenantShareGroupOnly("tenant-1", "cedar73")).toEqual({
      shareGroupEmail: GROUP_EMAIL,
    });
    expect(provisionTenantShareGroup).toHaveBeenCalled();
  });

  it("still refuses a district with no service account", async () => {
    getServiceAccountInfo.mockResolvedValue(null);
    await expect(provisionTenantShareGroupOnly("tenant-1", "cedar73")).rejects.toThrow(
      /no service account/i
    );
  });

  it("still refuses when Workspace groups are not configured", async () => {
    workspaceGroupsConfigured.mockResolvedValue(false);
    getServiceAccountInfo.mockResolvedValue(WITHOUT_GROUP);
    await expect(provisionTenantShareGroupOnly("tenant-1", "cedar73")).rejects.toThrow(
      /not configured/i
    );
  });
});
