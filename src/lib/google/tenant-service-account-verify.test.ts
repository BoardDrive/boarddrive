import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Recording verification from a proof obtained elsewhere.
 *
 * The bug this closes: "Test connection" ran under
 * `setupCredentialForTenant` — any STORED key — while real uploads ran under
 * `credentialForTenant` — VERIFIED keys only. A district provisioned with its
 * own account therefore passed every test an admin could press, on its own
 * key, and then served traffic on the platform account, which for such a
 * district was never added to its Shared Drive at all. Every upload 404'd on
 * the root folder while the test button stayed green.
 *
 * The write the test performs is the same write verification attests, so the
 * fix is to record it rather than ask someone to repeat it. That makes the
 * race guard the interesting part: this caller has no installId of its own
 * (it found the key already installed), so it must not be able to certify a
 * key that was swapped underneath it.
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

const { markVerifiedByProof, setShareGroupMetadata } = await import("./tenant-service-account");

function stored(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    installId: "install-1",
    keyEncrypted: "enc:{}",
    clientEmail: "bd-example2@boarddrive-com.iam.gserviceaccount.com",
    addedAt: "2026-08-11T00:00:00.000Z",
    verifiedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  findFirst.mockReset();
  update.mockClear();
  set.mockClear();
  where.mockClear();
});

describe("markVerifiedByProof", () => {
  it("stamps the stored key as verified", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: stored() });

    expect(await markVerifiedByProof("tenant-1")).toBe(true);
    expect(update).toHaveBeenCalled();
    const written = set.mock.calls[0]![0].driveServiceAccount;
    expect(written.verifiedAt).toEqual(expect.any(String));
    // The key itself must survive untouched — this records a fact about the
    // stored credential, it does not reinstall one.
    expect(written.keyEncrypted).toBe("enc:{}");
    expect(written.installId).toBe("install-1");
  });

  it("preserves share group metadata when stamping verified", async () => {
    findFirst.mockResolvedValue({
      driveServiceAccount: stored({
        shareGroupEmail: "example2@share.boarddrive.com",
        shareGroupId: "gid-1",
      }),
    });

    expect(await markVerifiedByProof("tenant-1")).toBe(true);
    const written = set.mock.calls[0]![0].driveServiceAccount;
    expect(written.shareGroupEmail).toBe("example2@share.boarddrive.com");
    expect(written.shareGroupId).toBe("gid-1");
  });

  it("does nothing when the district has no key installed", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: null });

    expect(await markVerifiedByProof("tenant-1")).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("is a no-op for a tenant row that does not exist", async () => {
    findFirst.mockResolvedValue(undefined);

    expect(await markVerifiedByProof("tenant-1")).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("certifies the key it actually read, not a newer one", async () => {
    // Two reads happen: this function's own, and markVerified's re-read. A key
    // replaced between them means the proof belongs to a credential nobody is
    // using any more, and stamping would mark a key verified that nothing
    // tested.
    findFirst
      .mockResolvedValueOnce({ driveServiceAccount: stored({ installId: "install-1" }) })
      .mockResolvedValueOnce({ driveServiceAccount: stored({ installId: "install-2" }) });

    expect(await markVerifiedByProof("tenant-1")).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("setShareGroupMetadata", () => {
  it("writes group fields onto the matching install", async () => {
    findFirst.mockResolvedValue({ driveServiceAccount: stored() });

    expect(
      await setShareGroupMetadata("tenant-1", "ex@share.boarddrive.com", "gid-1", "install-1")
    ).toBe(true);
    const written = set.mock.calls[0]![0].driveServiceAccount;
    expect(written.shareGroupEmail).toBe("ex@share.boarddrive.com");
    expect(written.shareGroupId).toBe("gid-1");
    expect(written.keyEncrypted).toBe("enc:{}");
    expect(written.installId).toBe("install-1");
  });

  it("refuses to write if a different key is stored", async () => {
    findFirst.mockResolvedValue({
      driveServiceAccount: stored({ installId: "install-2" }),
    });

    expect(
      await setShareGroupMetadata("tenant-1", "ex@share.boarddrive.com", "gid-1", "install-1")
    ).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
});
