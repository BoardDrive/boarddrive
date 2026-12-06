import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Which failures the probe waits out, and which it reports straight away.
 *
 * This exists because the first version got it wrong in production. It watched
 * for a Drive 401/403, reasoning that a key Google had not published yet would
 * be refused. It is refused — but at TOKEN EXCHANGE, not by Drive:
 *
 *   POST oauth2.googleapis.com/token -> 400 invalid_grant: Invalid JWT Signature
 *
 * That happens before any Drive API call, so it never looked like a Drive
 * error and the retry never fired once. A real rotation failed on its first
 * attempt, having waited zero of the seconds it was written to wait, and
 * rolled itself back.
 *
 * So the property worth pinning is about the shape of the ERROR rather than
 * the number of retries: an unpublished key must be waited out, and a genuine
 * misconfiguration must not be.
 */

const uploadFile = vi.fn();
const deleteFile = vi.fn();
const pingCredential = vi.fn();
vi.mock("./drive", () => ({
  uploadFile: (...a: unknown[]) => uploadFile(...a),
  deleteFile: (...a: unknown[]) => deleteFile(...a),
  pingCredential: (...a: unknown[]) => pingCredential(...a),
}));

const { proveTenantDriveAccess, waitForTenantCredential } = await import("./tenant-drive-probe");

function apiError(code: number, message = `HTTP ${code}`) {
  return Object.assign(new Error(message), { code });
}

/** What google-auth-library throws for a key IAM has not published yet. */
function unpublishedKeyError() {
  return Object.assign(new Error("invalid_grant: Invalid JWT Signature."), { code: 400 });
}

/** Drives the retry sleeps rather than waiting ~35s of real time. */
async function withFakeTimers<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const p = run();
    const settled = p.then(
      (v) => ({ ok: true as const, v }),
      (e) => ({ ok: false as const, e })
    );
    await vi.runAllTimersAsync();
    const r = await settled;
    if (!r.ok) throw r.e;
    return r.v;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  vi.useRealTimers();
  pingCredential.mockReset();
  uploadFile.mockReset();
  deleteFile.mockReset();
  deleteFile.mockResolvedValue(undefined);
});

describe("proveTenantDriveAccess", () => {
  it("waits out a key Google has not published yet", async () => {
    // The exact failure that shipped. Not a Drive status at all.
    uploadFile
      .mockRejectedValueOnce(unpublishedKeyError())
      .mockRejectedValueOnce(unpublishedKeyError())
      .mockResolvedValue({ id: "probe-1", name: "probe.txt" });

    await withFakeTimers(() =>
      proveTenantDriveAccess("tenant-1", "folder-1", { retryNewKeyPropagation: true })
    );

    expect(uploadFile).toHaveBeenCalledTimes(3);
    expect(deleteFile).toHaveBeenCalledWith(
      { kind: "tenant", tenantId: "tenant-1" },
      "probe-1"
    );
  });

  it("waits out a Drive-level refusal right after minting", async () => {
    uploadFile
      .mockRejectedValueOnce(apiError(403))
      .mockResolvedValue({ id: "probe-1", name: "probe.txt" });

    await withFakeTimers(() =>
      proveTenantDriveAccess("tenant-1", "folder-1", { retryNewKeyPropagation: true })
    );

    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it("gives up once the window is exhausted", async () => {
    uploadFile.mockRejectedValue(unpublishedKeyError());

    await expect(
      withFakeTimers(() =>
        proveTenantDriveAccess("tenant-1", "folder-1", { retryNewKeyPropagation: true })
      )
    ).rejects.toThrow(/invalid_grant/);
  });

  it("reports a 404 immediately — waiting cannot make the account a member", async () => {
    uploadFile.mockRejectedValue(apiError(404, "File not found: folder-1"));

    await expect(
      proveTenantDriveAccess("tenant-1", "folder-1", { retryNewKeyPropagation: true })
    ).rejects.toThrow(/File not found/);
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it("never retries when the caller did not ask — a pasted key is not newly minted", async () => {
    // Key installation goes through here too. That key is minutes or hours
    // old, so invalid_grant means a bad key and waiting only delays the news.
    uploadFile.mockRejectedValue(unpublishedKeyError());

    await expect(proveTenantDriveAccess("tenant-1", "folder-1")).rejects.toThrow();
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it("treats a probe it could not clean up as a success", async () => {
    // The write is what was being proven. A leftover file is litter.
    uploadFile.mockResolvedValue({ id: "probe-1", name: "probe.txt" });
    deleteFile.mockRejectedValue(new Error("trash failed"));

    await expect(proveTenantDriveAccess("tenant-1", "folder-1")).resolves.toBeUndefined();
  });
});

/**
 * The same waiting-out, one step earlier and with nothing to prove about a
 * district's Drive — just that Google will accept the credential at all.
 *
 * It runs right after a district's account is minted, ahead of the folder
 * share and the settings save. Everything about it is shaped by what those
 * next steps do with a failure: they report a SHARING problem, so an
 * unpropagated key reaching them sends an admin to Drive to fix something that
 * was never wrong. Hence a wait here, and hence a `false` rather than a throw —
 * the account is installed either way, and those steps stay the ones that
 * describe whatever they actually hit.
 */
describe("waitForTenantCredential", () => {
  it("returns true as soon as Google accepts the credential", async () => {
    pingCredential.mockResolvedValue(undefined);

    await expect(waitForTenantCredential("tenant-1")).resolves.toBe(true);
    expect(pingCredential).toHaveBeenCalledTimes(1);
    expect(pingCredential).toHaveBeenCalledWith({ kind: "tenant", tenantId: "tenant-1" });
  });

  it("waits out a key IAM has not published yet, then succeeds", async () => {
    pingCredential
      .mockRejectedValueOnce(unpublishedKeyError())
      .mockRejectedValueOnce(unpublishedKeyError())
      .mockResolvedValue(undefined);

    await expect(withFakeTimers(() => waitForTenantCredential("tenant-1"))).resolves.toBe(true);
    expect(pingCredential).toHaveBeenCalledTimes(3);
  });

  it("gives up quietly on a failure that is not propagation", async () => {
    // A 404 is not something waiting fixes, and it is not this function's to
    // report — the next step will say something specific about it.
    pingCredential.mockRejectedValue(apiError(404));

    await expect(waitForTenantCredential("tenant-1")).resolves.toBe(false);
    expect(pingCredential).toHaveBeenCalledTimes(1);
  });

  it("returns false rather than throwing when the window is exhausted", async () => {
    pingCredential.mockRejectedValue(unpublishedKeyError());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(withFakeTimers(() => waitForTenantCredential("tenant-1"))).resolves.toBe(false);
    warn.mockRestore();
  });
});
