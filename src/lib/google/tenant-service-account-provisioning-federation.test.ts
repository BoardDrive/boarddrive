import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Provisioning a district that will never have a key.
 *
 * The account is still created — it is the Drive member and the share group's
 * only member — but instead of minting a key we grant it to this deployment's
 * federated principal. Three things are worth pinning down:
 *
 *  1. **No key is minted.** A stray `keys.create` would leave key material in
 *     GCP for an account whose whole point is not having any.
 *  2. **The grant is additive and idempotent.** It is a read-modify-write on a
 *     policy that may already carry unrelated bindings; clobbering them would
 *     revoke access nobody asked to revoke, and re-running provisioning or the
 *     backfill must not keep appending duplicates.
 *  3. **Rotation refuses.** There is nothing to rotate, and saying so beats the
 *     generic "stored key could not be read", which reads like corruption.
 */

const serviceAccountsCreate = vi.fn();
const getIamPolicy = vi.fn();
const setIamPolicy = vi.fn();
const keysCreate = vi.fn();
const keysList = vi.fn();
const keysDelete = vi.fn();
const setServiceAccount = vi.fn();
const setFederatedServiceAccount = vi.fn();
const getServiceAccountInfo = vi.fn();
const getServiceAccountKey = vi.fn();
const markVerified = vi.fn();
const getPlatformSetting = vi.fn();
const getTenantSetting = vi.fn();

vi.mock("@googleapis/iam", () => ({
  iam: () => ({
    projects: {
      serviceAccounts: {
        create: serviceAccountsCreate,
        delete: vi.fn(),
        getIamPolicy,
        setIamPolicy,
        keys: { create: keysCreate, list: keysList, delete: keysDelete },
      },
    },
  }),
}));
vi.mock("./credentials", () => ({ getCloudPlatformAuth: async () => ({}), clearAuthCache: vi.fn() }));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: (...args: unknown[]) => getPlatformSetting(...args),
  getTenantSetting: (...args: unknown[]) => getTenantSetting(...args),
}));
vi.mock("./federation", () => ({
  federationConfigured: () => true,
  federatedPrincipalSet: () =>
    "principalSet://iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/vercel/attribute.environment/production",
}));
vi.mock("./tenant-service-account", () => ({
  setServiceAccount: (...args: unknown[]) => setServiceAccount(...args),
  setFederatedServiceAccount: (...args: unknown[]) => setFederatedServiceAccount(...args),
  setShareGroupMetadata: vi.fn(),
  getServiceAccountInfo: (...args: unknown[]) => getServiceAccountInfo(...args),
  getServiceAccountKey: (...args: unknown[]) => getServiceAccountKey(...args),
  getServiceAccountInstallId: vi.fn().mockResolvedValue("install-1"),
  getShareGroupMetadata: vi.fn().mockResolvedValue({ shareGroupEmail: null, shareGroupId: null }),
  markVerified: (...args: unknown[]) => markVerified(...args),
}));
vi.mock("./workspace-groups", () => ({
  provisionTenantShareGroup: vi.fn(),
  deleteTenantShareGroup: vi.fn(),
  workspaceGroupsConfigured: vi.fn().mockResolvedValue(false),
}));
const proveTenantDriveAccess = vi.fn();
vi.mock("./tenant-drive-probe", () => ({
  proveTenantDriveAccess: (...args: unknown[]) => proveTenantDriveAccess(...args),
}));

const {
  provisionTenantServiceAccount,
  grantFederatedAccess,
  deleteUserManagedKeys,
  rotateTenantServiceAccountKey,
  convertTenantToFederation,
} = await import("./tenant-service-account-provisioning");

const PRINCIPAL =
  "principalSet://iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/vercel/attribute.environment/production";
const ROLE = "roles/iam.workloadIdentityUser";
const ACCOUNT = "bd-willow@boarddrive-platform.iam.gserviceaccount.com";

/** The policy the last setIamPolicy write proposed. */
function writtenPolicy() {
  return setIamPolicy.mock.calls.at(-1)![0].requestBody.policy;
}

beforeEach(() => {
  vi.clearAllMocks();
  // No platform key: a federated deployment holds none, so the project id has
  // to come from the gcpProjectId setting.
  getPlatformSetting.mockImplementation(async (key: string) =>
    key === "gcpProjectId" ? "boarddrive-platform" : null
  );
  getTenantSetting.mockResolvedValue("folder-1");
  serviceAccountsCreate.mockResolvedValue({ data: { email: ACCOUNT } });
  getIamPolicy.mockResolvedValue({ data: { etag: "etag-1", bindings: [] } });
  setIamPolicy.mockResolvedValue({ data: {} });
  setFederatedServiceAccount.mockResolvedValue({
    info: { clientEmail: ACCOUNT, federated: true },
    installId: "install-1",
  });
  getServiceAccountInfo.mockResolvedValue({ clientEmail: ACCOUNT, federated: true });
  getServiceAccountKey.mockResolvedValue('{"client_email":"old-key-json"}');
  proveTenantDriveAccess.mockResolvedValue(undefined);
});

describe("provisionTenantServiceAccount, federated", () => {
  it("grants workload identity access instead of minting a key", async () => {
    await provisionTenantServiceAccount("tenant-1", "willow-creek");

    expect(keysCreate).not.toHaveBeenCalled();
    expect(writtenPolicy().bindings).toEqual([{ role: ROLE, members: [PRINCIPAL] }]);
    expect(setFederatedServiceAccount).toHaveBeenCalledWith("tenant-1", ACCOUNT);
  });

  it("stores no key material for the district", async () => {
    await provisionTenantServiceAccount("tenant-1", "willow-creek");
    expect(setServiceAccount).not.toHaveBeenCalled();
  });

  it("takes the project from gcpProjectId when there is no platform key to read one from", async () => {
    await provisionTenantServiceAccount("tenant-1", "willow-creek");
    expect(serviceAccountsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "projects/boarddrive-platform" })
    );
  });
});

describe("grantFederatedAccess", () => {
  it("adds the principal to an existing binding without dropping its members", async () => {
    getIamPolicy.mockResolvedValue({
      data: { etag: "etag-1", bindings: [{ role: ROLE, members: ["principalSet://other"] }] },
    });

    await grantFederatedAccess("boarddrive-platform", ACCOUNT);

    expect(writtenPolicy().bindings).toEqual([
      { role: ROLE, members: ["principalSet://other", PRINCIPAL] },
    ]);
  });

  it("leaves unrelated roles alone", async () => {
    getIamPolicy.mockResolvedValue({
      data: {
        etag: "etag-1",
        bindings: [{ role: "roles/iam.serviceAccountTokenCreator", members: ["user:a@b.c"] }],
      },
    });

    await grantFederatedAccess("boarddrive-platform", ACCOUNT);

    expect(writtenPolicy().bindings).toEqual([
      { role: "roles/iam.serviceAccountTokenCreator", members: ["user:a@b.c"] },
      { role: ROLE, members: [PRINCIPAL] },
    ]);
  });

  it("writes nothing when the grant already exists", async () => {
    // Re-provisioning a slug and re-running the backfill both land here.
    getIamPolicy.mockResolvedValue({
      data: { etag: "etag-1", bindings: [{ role: ROLE, members: [PRINCIPAL] }] },
    });

    expect(await grantFederatedAccess("boarddrive-platform", ACCOUNT)).toEqual({ granted: false });
    expect(setIamPolicy).not.toHaveBeenCalled();
  });

  it("returns the etag it read, so a concurrent grant loses instead of clobbering", async () => {
    await grantFederatedAccess("boarddrive-platform", ACCOUNT);
    expect(writtenPolicy().etag).toBe("etag-1");
  });
});

describe("deleteUserManagedKeys", () => {
  it("deletes every user-managed key on the account", async () => {
    keysList.mockResolvedValue({
      data: { keys: [{ name: "projects/p/serviceAccounts/a/keys/k1" }, { name: "…/k2" }] },
    });

    expect(await deleteUserManagedKeys("boarddrive-platform", ACCOUNT)).toEqual({ deleted: 2 });
    expect(keysList).toHaveBeenCalledWith(
      expect.objectContaining({ keyTypes: ["USER_MANAGED"] })
    );
    expect(keysDelete).toHaveBeenCalledTimes(2);
  });

  it("is a no-op for an account that already has none", async () => {
    keysList.mockResolvedValue({ data: {} });
    expect(await deleteUserManagedKeys("boarddrive-platform", ACCOUNT)).toEqual({ deleted: 0 });
    expect(keysDelete).not.toHaveBeenCalled();
  });
});

describe("rotateTenantServiceAccountKey, federated", () => {
  it("refuses, and says why", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: true,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow(
      /federation — there is no key to rotate/
    );
    expect(keysCreate).not.toHaveBeenCalled();
  });
});

describe("convertTenantToFederation", () => {
  const PROJECT = "boarddrive-platform";
  const TENANT = "tenant-1";

  it("skips when the district has no service account on record", async () => {
    getServiceAccountInfo.mockResolvedValue(null);
    expect(await convertTenantToFederation(PROJECT, TENANT)).toEqual({
      outcome: "skipped",
      reason: "no service account on record",
    });
    expect(setIamPolicy).not.toHaveBeenCalled();
  });

  it("skips a district that is already federated", async () => {
    getServiceAccountInfo.mockResolvedValue({ clientEmail: ACCOUNT, federated: true });
    const result = await convertTenantToFederation(PROJECT, TENANT);
    expect(result).toMatchObject({ outcome: "skipped" });
    expect(setIamPolicy).not.toHaveBeenCalled();
  });

  it("refuses to convert blind when the stored key cannot be read", async () => {
    // The key is the rollback material — converting without it would leave a
    // failed conversion with nothing to roll back to.
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });
    getServiceAccountKey.mockResolvedValue(null);

    const result = await convertTenantToFederation(PROJECT, TENANT);
    expect(result).toMatchObject({ outcome: "skipped" });
    expect(setIamPolicy).not.toHaveBeenCalled();
  });

  it("grants access and flips the record, preserving verification", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });

    await convertTenantToFederation(PROJECT, TENANT);

    expect(writtenPolicy().bindings).toContainEqual({ role: ROLE, members: [PRINCIPAL] });
    expect(setFederatedServiceAccount).toHaveBeenCalledWith(TENANT, ACCOUNT, {
      preserveVerification: true,
    });
  });

  it("converts an unverified district without attempting to prove it", async () => {
    // Proving needs a Drive root folder a fresh district may not have yet —
    // it gets proven normally later (Test connection), same as on a key.
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: null,
    });

    const result = await convertTenantToFederation(PROJECT, TENANT);

    expect(proveTenantDriveAccess).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "converted",
      clientEmail: ACCOUNT,
      proven: false,
      note: "was not verified before",
    });
  });

  it("converts without proving when there is no Drive root folder set", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });
    getTenantSetting.mockResolvedValue(null);

    const result = await convertTenantToFederation(PROJECT, TENANT);

    expect(proveTenantDriveAccess).not.toHaveBeenCalled();
    expect(result).toEqual({
      outcome: "converted",
      clientEmail: ACCOUNT,
      proven: false,
      note: "no Drive root folder set",
    });
  });

  it("proves a previously-verified district against its real Drive folder", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });

    const result = await convertTenantToFederation(PROJECT, TENANT);

    expect(proveTenantDriveAccess).toHaveBeenCalledWith(TENANT, "folder-1");
    expect(result).toEqual({ outcome: "converted", clientEmail: ACCOUNT, proven: true });
  });

  it("rolls back to the working key when the federated proof fails", async () => {
    // The outage this guards against: a failed conversion must not leave the
    // district on neither credential.
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: ACCOUNT,
      federated: false,
      verifiedAt: "2026-08-12T00:00:00.000Z",
    });
    const proofError = new Error("404 not found");
    proveTenantDriveAccess.mockRejectedValue(proofError);
    setServiceAccount.mockResolvedValue({
      info: { clientEmail: ACCOUNT, federated: false },
      installId: "install-rollback",
    });

    await expect(convertTenantToFederation(PROJECT, TENANT)).rejects.toThrow(proofError);

    expect(setServiceAccount).toHaveBeenCalledWith(TENANT, '{"client_email":"old-key-json"}');
    // Re-stamped, not re-probed — the credential being restored held a
    // verifiedAt moments ago and nothing about the district's Drive changed.
    expect(markVerified).toHaveBeenCalledWith(TENANT, "install-rollback");
  });
});
