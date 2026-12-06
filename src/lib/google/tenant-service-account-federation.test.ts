import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The stored record for a district that authenticates without a key.
 *
 * v1 holds an encrypted key; v2 holds only an address to impersonate. Both are
 * readable at once because the fleet converts district by district, so the
 * interesting cases are all about the seam:
 *
 *  - a v2 record must never be read as "has a key" (it would decrypt nothing)
 *  - a v1 record must never be read as federated (its binding may not exist)
 *  - converting must not silently un-verify a district. `verifiedAt` gates live
 *    traffic: dropping it routes the district to the platform account, which
 *    for a district provisioned on its own account was never added to its
 *    Shared Drive — so every Drive call 404s. That is the outage
 *    `rotateTenantServiceAccountKey` is careful to avoid, and conversion has to
 *    be equally careful.
 */

const findFirst = vi.fn();
const where = vi.fn();
const set = vi.fn((_v: { driveServiceAccount: Record<string, unknown> }) => ({ where }));
const update = vi.fn(() => ({ set }));

vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({ query: { tenants: { findFirst } }, update }),
}));
vi.mock("@/lib/db/control-schema", () => ({ tenants: { id: "id" } }));
vi.mock("@/lib/db/secret-box", () => ({
  encryptSecret: (v: string) => `enc:${v}`,
  decryptSecret: (v: string) => String(v).replace(/^enc:/, ""),
}));

const {
  getServiceAccountInfo,
  getServiceAccountKey,
  getServiceAccountCredential,
  setFederatedServiceAccount,
} = await import("./tenant-service-account");

const EMAIL = "bd-willow@boarddrive-123.iam.gserviceaccount.com";

function v1(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    installId: "install-1",
    keyEncrypted: 'enc:{"client_email":"x"}',
    clientEmail: EMAIL,
    addedAt: "2026-08-11T00:00:00.000Z",
    verifiedAt: "2026-08-12T00:00:00.000Z",
    ...overrides,
  };
}

function v2(overrides: Record<string, unknown> = {}) {
  return {
    version: 2,
    installId: "install-2",
    keyEncrypted: null,
    clientEmail: EMAIL,
    addedAt: "2026-08-11T00:00:00.000Z",
    verifiedAt: "2026-08-12T00:00:00.000Z",
    ...overrides,
  };
}

/** What was written to the column by the last update. */
function written(): Record<string, unknown> {
  return set.mock.calls.at(-1)![0].driveServiceAccount as Record<string, unknown>;
}

beforeEach(() => {
  findFirst.mockReset();
  update.mockClear();
  set.mockClear();
  where.mockClear();
});

describe("reading a federated record", () => {
  it("reports it as federated", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v2() });
    const info = await getServiceAccountInfo("tenant-1");
    expect(info?.federated).toBe(true);
    expect(info?.clientEmail).toBe(EMAIL);
  });

  it("still reports a key-based record as not federated", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v1() });
    expect((await getServiceAccountInfo("tenant-1"))?.federated).toBe(false);
  });

  it("has no key to hand out", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v2() });
    expect(await getServiceAccountKey("tenant-1")).toBeNull();
  });

  it("resolves to an impersonation credential, not key material", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v2() });
    expect(await getServiceAccountCredential("tenant-1")).toEqual({
      mode: "federated",
      clientEmail: EMAIL,
    });
  });

  it("resolves a v1 record to its decrypted key", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v1() });
    expect(await getServiceAccountCredential("tenant-1")).toEqual({
      mode: "key",
      clientEmail: EMAIL,
      keyJson: '{"client_email":"x"}',
    });
  });

  it("rejects a v2 record with nobody to impersonate", async () => {
    // The v2 equivalent of a v1 record with no key: unusable, and "unusable"
    // must read as "not configured" rather than as a half-working credential.
    findFirst.mockResolvedValue({ driveServiceAccount: v2({ clientEmail: "" }) });
    expect(await getServiceAccountInfo("tenant-1")).toBeNull();
    expect(await getServiceAccountCredential("tenant-1")).toBeNull();
  });

  it("still rejects a v1 record with no key", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v1({ keyEncrypted: "" }) });
    expect(await getServiceAccountInfo("tenant-1")).toBeNull();
  });

  it("rejects a version it does not know", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v2({ version: 3 }) });
    expect(await getServiceAccountInfo("tenant-1")).toBeNull();
  });
});

describe("setFederatedServiceAccount", () => {
  it("stores no key material", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: v1() });
    await setFederatedServiceAccount("tenant-1", EMAIL);
    expect(written()).toMatchObject({ version: 2, keyEncrypted: null, clientEmail: EMAIL });
  });

  it("leaves a newly provisioned district unverified", async () => {
    // Nothing has proven this account can write to a Shared Drive it has
    // probably not been added to yet.
    findFirst.mockResolvedValue({ driveServiceAccount: null });
    await setFederatedServiceAccount("tenant-1", EMAIL);
    expect(written().verifiedAt).toBeNull();
  });

  it("carries verification across a conversion of the same account", async () => {
    // The district's Drive grants membership to the ADDRESS, which has not
    // changed — only how we authenticate as it. Resetting here is the outage.
    findFirst.mockResolvedValue({ driveServiceAccount: v1() });
    await setFederatedServiceAccount("tenant-1", EMAIL, { preserveVerification: true });
    expect(written().verifiedAt).toBe("2026-08-12T00:00:00.000Z");
  });

  it("refuses to carry verification onto a different account", async () => {
    // A different address is a different member of the drive, and nothing has
    // proven the new one is a member at all.
    findFirst.mockResolvedValue({ driveServiceAccount: v1() });
    await setFederatedServiceAccount("tenant-1", "someone-else@example.iam.gserviceaccount.com", {
      preserveVerification: true,
    });
    expect(written().verifiedAt).toBeNull();
  });

  it("keeps the share group when the account is unchanged", async () => {
    findFirst.mockResolvedValue({
      driveServiceAccount: v1({ shareGroupEmail: "willow@share.example.com", shareGroupId: "g1" }),
    });
    await setFederatedServiceAccount("tenant-1", EMAIL, { preserveVerification: true });
    expect(written()).toMatchObject({
      shareGroupEmail: "willow@share.example.com",
      shareGroupId: "g1",
    });
  });

  it("needs an address", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: null });
    await expect(setFederatedServiceAccount("tenant-1", "")).rejects.toThrow(/client email/);
    expect(update).not.toHaveBeenCalled();
  });
});
