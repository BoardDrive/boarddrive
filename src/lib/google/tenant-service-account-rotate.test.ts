import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Key rotation, and the invariant that makes it invisible to a district.
 *
 * Rotation replaces the KEY on an existing service account. The account's
 * address is unchanged, and the address is what the district's Shared Drive
 * grants membership to — so a correct rotation needs nothing from them. Every
 * test below is really checking one of the two ways that promise could break:
 *
 *  1. Leaving the district on an UNPROVEN key. setServiceAccount resets
 *     verifiedAt, so a stored-but-unproven key routes traffic to the shared
 *     platform account, which for a converted district is not a member of
 *     their Drive. That is an outage, arrived at from a maintenance action
 *     nobody was supposed to notice — so a failed probe must roll back, and
 *     the rollback must restore verifiedAt too.
 *  2. Deleting a key that is still in use. The old key is retired only after
 *     the new one is proven, never before.
 */

const keysCreate = vi.fn();
const keysDelete = vi.fn();
const setServiceAccount = vi.fn();
const markVerified = vi.fn();
const getServiceAccountInfo = vi.fn();
const getServiceAccountKey = vi.fn();
const getPlatformSetting = vi.fn();
const getTenantSetting = vi.fn();
const proveTenantDriveAccess = vi.fn();

vi.mock("@googleapis/iam", () => ({
  iam: () => ({
    projects: {
      serviceAccounts: {
        create: vi.fn(),
        delete: vi.fn(),
        keys: { create: keysCreate, delete: keysDelete },
      },
    },
  }),
}));
vi.mock("./credentials", () => ({
  getCloudPlatformAuth: async () => ({}),
  clearAuthCache: () => {},
}));
vi.mock("./gaxios-fetch", () => ({ platformFetch: undefined }));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: (...a: unknown[]) => getPlatformSetting(...a),
  getTenantSetting: (...a: unknown[]) => getTenantSetting(...a),
}));
vi.mock("./tenant-service-account", () => ({
  setServiceAccount: (...a: unknown[]) => setServiceAccount(...a),
  getServiceAccountInfo: (...a: unknown[]) => getServiceAccountInfo(...a),
  getServiceAccountKey: (...a: unknown[]) => getServiceAccountKey(...a),
  markVerified: (...a: unknown[]) => markVerified(...a),
}));
vi.mock("./tenant-drive-probe", () => ({
  proveTenantDriveAccess: (...a: unknown[]) => proveTenantDriveAccess(...a),
}));

const { rotateTenantServiceAccountKey } = await import("./tenant-service-account-provisioning");

const EMAIL = "bd-example4@boarddrive-com.iam.gserviceaccount.com";
const ACCOUNT = `projects/boarddrive-com/serviceAccounts/${EMAIL}`;
const OLD_KEY = JSON.stringify({ type: "service_account", private_key_id: "old-key-id" });
const NEW_KEY = JSON.stringify({ type: "service_account", private_key_id: "new-key-id" });

function b64(s: string) {
  return Buffer.from(s, "utf8").toString("base64");
}

beforeEach(() => {
  for (const m of [
    keysCreate, keysDelete, setServiceAccount, markVerified,
    getServiceAccountInfo, getServiceAccountKey, getPlatformSetting,
    getTenantSetting, proveTenantDriveAccess,
  ]) m.mockReset();

  getPlatformSetting.mockResolvedValue(
    JSON.stringify({ type: "service_account", project_id: "boarddrive-com" })
  );
  getTenantSetting.mockResolvedValue("root-folder-1");
  getServiceAccountInfo.mockResolvedValue({
    clientEmail: EMAIL,
    addedAt: "2026-08-01T00:00:00.000Z",
    verifiedAt: "2026-08-01T01:00:00.000Z",
    shareGroupEmail: "example4@share.boarddrive.com",
    shareGroupId: "g1",
  });
  getServiceAccountKey.mockResolvedValue(OLD_KEY);
  keysCreate.mockResolvedValue({
    data: { privateKeyData: b64(NEW_KEY), name: `${ACCOUNT}/keys/new-key-id` },
  });
  setServiceAccount.mockResolvedValue({
    info: {
      clientEmail: EMAIL,
      addedAt: "now",
      verifiedAt: null,
      shareGroupEmail: "example4@share.boarddrive.com",
      shareGroupId: "g1",
    },
    installId: "install-2",
  });
  markVerified.mockResolvedValue(true);
  proveTenantDriveAccess.mockResolvedValue(undefined);
  keysDelete.mockResolvedValue({});
});

describe("rotateTenantServiceAccountKey", () => {
  it("keeps the same account, so the district's Drive membership still applies", async () => {
    const result = await rotateTenantServiceAccountKey("tenant-1");

    expect(keysCreate).toHaveBeenCalledWith(expect.objectContaining({ name: ACCOUNT }));
    expect(result.clientEmail).toBe(EMAIL);
  });

  it("proves the new key and records it before retiring the old one", async () => {
    const order: string[] = [];
    setServiceAccount.mockImplementation(async () => {
      order.push("store");
      return { info: { clientEmail: EMAIL }, installId: "install-2" };
    });
    proveTenantDriveAccess.mockImplementation(async () => void order.push("prove"));
    markVerified.mockImplementation(async () => (order.push("verify"), true));
    keysDelete.mockImplementation(async () => (order.push("delete-old"), {}));

    const result = await rotateTenantServiceAccountKey("tenant-1");

    expect(order).toEqual(["store", "prove", "verify", "delete-old"]);
    expect(keysDelete).toHaveBeenCalledWith({ name: `${ACCOUNT}/keys/old-key-id` });
    expect(result.oldKeyDeleted).toBe(true);
    // Retried, because the key is seconds old and IAM has not necessarily
    // published it yet.
    expect(proveTenantDriveAccess).toHaveBeenCalledWith(
      "tenant-1",
      "root-folder-1",
      { retryNewKeyPropagation: true }
    );
  });

  it("restores the previous key AND its verified stamp when the probe fails", async () => {
    // The stamp is the point. Restoring the key alone would leave the district
    // resolving to the platform account — an outage caused by the rollback
    // rather than by the failure it was recovering from.
    proveTenantDriveAccess.mockRejectedValue(new Error("Drive denied access"));
    setServiceAccount
      .mockResolvedValueOnce({ info: { clientEmail: EMAIL }, installId: "install-2" })
      .mockResolvedValueOnce({ info: { clientEmail: EMAIL }, installId: "install-restored" });

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow(/denied access/);

    expect(setServiceAccount).toHaveBeenLastCalledWith("tenant-1", OLD_KEY);
    expect(markVerified).toHaveBeenCalledWith("tenant-1", "install-restored");
  });

  it("deletes the NEW key on rollback, never the old one still in use", async () => {
    proveTenantDriveAccess.mockRejectedValue(new Error("nope"));

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow();

    expect(keysDelete).toHaveBeenCalledWith({ name: `${ACCOUNT}/keys/new-key-id` });
    expect(keysDelete).not.toHaveBeenCalledWith({ name: `${ACCOUNT}/keys/old-key-id` });
  });

  it("rolls back when a concurrent install won the verify race", async () => {
    markVerified.mockResolvedValue(false);

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow(/Another key/);
    expect(setServiceAccount).toHaveBeenLastCalledWith("tenant-1", OLD_KEY);
  });

  it("reports rather than throws when the old key cannot be deleted", async () => {
    // The district is already on a proven new key at this point. Failing the
    // whole call would describe a rotation that did in fact succeed.
    keysDelete.mockRejectedValue(new Error("permission denied"));

    const result = await rotateTenantServiceAccountKey("tenant-1");

    expect(result.oldKeyDeleted).toBe(false);
  });

  it("refuses a district with no Drive root folder to prove against", async () => {
    getTenantSetting.mockResolvedValue(null);

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow(/root folder/);
    expect(keysCreate).not.toHaveBeenCalled();
  });

  it("refuses a district with no service account of its own", async () => {
    getServiceAccountInfo.mockResolvedValue(null);

    await expect(rotateTenantServiceAccountKey("tenant-1")).rejects.toThrow(/no service account/);
    expect(keysCreate).not.toHaveBeenCalled();
  });
});
