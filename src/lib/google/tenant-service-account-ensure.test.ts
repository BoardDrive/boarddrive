import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Giving a district its own Drive service account at the moment it connects a
 * folder, rather than only at tenant creation.
 *
 * The gap this closes is a real one a district walked into: self-serve signup
 * passes `provisionServiceAccount: false` (FREE cannot connect a Drive, and
 * GCP caps service accounts per project), nothing revisits that when the
 * district upgrades, and so the first Drive connection named the SHARED
 * platform address as the account to share with — the account per-district
 * accounts exist to keep out of new districts' drives.
 *
 * Three behaviours carry the whole thing and are pinned here:
 *
 *  - an existing account is never re-minted (that would strand the address a
 *    district may already have shared their drive with),
 *  - a missing one is minted and then WAITED on, because the folder probe that
 *    runs seconds later would otherwise fail on an unpropagated key and blame
 *    sharing,
 *  - and a failure is an outcome, not an exception: every caller is a setup
 *    step whose fallback is the platform account, so provisioning must never be
 *    what blocks a district from connecting their Drive.
 */

const PLATFORM_KEY = JSON.stringify({
  type: "service_account",
  project_id: "boarddrive-platform",
  client_email: "platform@boarddrive-platform.iam.gserviceaccount.com",
});

const TENANT_EMAIL = "bd-willow-creek@boarddrive-platform.iam.gserviceaccount.com";

const serviceAccountsCreate = vi.fn();
const keysCreate = vi.fn();
const setServiceAccount = vi.fn();
const getPlatformSetting = vi.fn();
const getServiceAccountInfo = vi.fn();
const waitForTenantCredential = vi.fn();

vi.mock("@googleapis/iam", () => ({
  iam: () => ({
    projects: {
      serviceAccounts: {
        create: serviceAccountsCreate,
        delete: vi.fn(),
        keys: { create: keysCreate },
      },
    },
  }),
}));
vi.mock("./credentials", () => ({
  getCloudPlatformAuth: async () => ({}),
  clearAuthCache: vi.fn(),
}));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: (...args: unknown[]) => getPlatformSetting(...args),
  getTenantSetting: vi.fn().mockResolvedValue(null),
}));
vi.mock("./tenant-service-account", () => ({
  setServiceAccount: (...args: unknown[]) => setServiceAccount(...args),
  setFederatedServiceAccount: vi.fn(),
  setShareGroupMetadata: vi.fn(),
  getServiceAccountInfo: (...args: unknown[]) => getServiceAccountInfo(...args),
  getServiceAccountKey: vi.fn(),
  getServiceAccountInstallId: vi.fn().mockResolvedValue("install-1"),
  getShareGroupMetadata: vi.fn().mockResolvedValue({ shareGroupEmail: null, shareGroupId: null }),
  markVerified: vi.fn(),
}));
vi.mock("./tenant-drive-probe", () => ({
  proveTenantDriveAccess: vi.fn(),
  waitForTenantCredential: (...args: unknown[]) => waitForTenantCredential(...args),
}));
vi.mock("./workspace-groups", () => ({
  provisionTenantShareGroup: vi.fn(),
  deleteTenantShareGroup: vi.fn(),
  workspaceGroupsConfigured: vi.fn().mockResolvedValue(false),
}));

const { ensureTenantServiceAccount } = await import("./tenant-service-account-provisioning");

const storedInfo = {
  clientEmail: TENANT_EMAIL,
  addedAt: "now",
  verifiedAt: null,
  shareGroupEmail: null,
  shareGroupId: null,
  federated: false,
};

beforeEach(() => {
  serviceAccountsCreate.mockReset();
  keysCreate.mockReset();
  setServiceAccount.mockReset();
  getPlatformSetting.mockReset();
  getServiceAccountInfo.mockReset();
  waitForTenantCredential.mockReset();

  getPlatformSetting.mockResolvedValue(PLATFORM_KEY);
  waitForTenantCredential.mockResolvedValue(true);
  serviceAccountsCreate.mockResolvedValue({ data: { email: TENANT_EMAIL } });
  keysCreate.mockResolvedValue({
    data: {
      name: `projects/boarddrive-platform/serviceAccounts/${TENANT_EMAIL}/keys/abc`,
      privateKeyData: Buffer.from(
        JSON.stringify({ type: "service_account", client_email: TENANT_EMAIL })
      ).toString("base64"),
    },
  });
  setServiceAccount.mockResolvedValue({ info: storedInfo, installId: "install-1" });
});

describe("ensureTenantServiceAccount", () => {
  it("leaves an existing account alone", async () => {
    getServiceAccountInfo.mockResolvedValue(storedInfo);

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result).toEqual({ status: "existing", clientEmail: TENANT_EMAIL });
    expect(serviceAccountsCreate).not.toHaveBeenCalled();
    expect(keysCreate).not.toHaveBeenCalled();
  });

  it("keeps an account that has never been verified", async () => {
    // The state a district is in for the whole of setup: stored, and waiting
    // for exactly the folder share the caller is about to perform. Minting a
    // second account here would leave the district sharing with an address
    // nothing uses.
    getServiceAccountInfo.mockResolvedValue({ ...storedInfo, verifiedAt: null });

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result.status).toBe("existing");
    expect(serviceAccountsCreate).not.toHaveBeenCalled();
  });

  it("mints one for a district that has none, and waits for it to propagate", async () => {
    getServiceAccountInfo.mockResolvedValueOnce(null).mockResolvedValue(storedInfo);

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result).toEqual({ status: "created", clientEmail: TENANT_EMAIL, ready: true });
    expect(serviceAccountsCreate).toHaveBeenCalled();
    expect(setServiceAccount).toHaveBeenCalled();
    expect(waitForTenantCredential).toHaveBeenCalledWith("tenant-1");
  });

  it("still reports the new account when propagation hasn't caught up", async () => {
    // Not a failure to report here: the share and save steps that follow do
    // their own checking, and the account is genuinely installed.
    getServiceAccountInfo.mockResolvedValueOnce(null).mockResolvedValue(storedInfo);
    waitForTenantCredential.mockResolvedValue(false);

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result).toEqual({ status: "created", clientEmail: TENANT_EMAIL, ready: false });
  });

  it("reports a provisioning failure instead of throwing it", async () => {
    // A deployment with no Service Account Creator grant. The district falls
    // back to the platform account, exactly as it did before this existed —
    // what must NOT happen is the Drive connection failing outright.
    getServiceAccountInfo.mockResolvedValue(null);
    serviceAccountsCreate.mockRejectedValue(
      Object.assign(new Error("Permission denied"), { code: 403 })
    );
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result.status).toBe("unavailable");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("reports unavailable when there is no GCP project configured at all", async () => {
    getServiceAccountInfo.mockResolvedValue(null);
    getPlatformSetting.mockResolvedValue(null);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await ensureTenantServiceAccount("tenant-1", "willow-creek");

    expect(result.status).toBe("unavailable");
    err.mockRestore();
  });
});
