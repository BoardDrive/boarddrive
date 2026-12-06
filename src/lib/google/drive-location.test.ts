import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Where a Drive id sits, from the service account's point of view.
 *
 * This is error-message logic, and getting it wrong is not cosmetic. The three
 * negative answers ask an admin to do three unrelated things: share the drive
 * with us, move the folder out of My Drive, or try again in a minute. The
 * settings page used to give all of them the middle answer, because
 * `resolveSharedDriveId` collapsed every failure to null — so an admin who
 * picked a Shared Drive folder before sharing it was told to move a folder that
 * was already exactly where it belonged.
 *
 * Drive answers 404 for things you cannot see as readily as for things that do
 * not exist, which is why "not a Shared Drive id" and "not a member yet" can
 * only be told apart by the second probe.
 */

const driveStub = {
  drives: { get: vi.fn() },
  files: { get: vi.fn() },
};

vi.mock("@googleapis/drive", () => ({
  drive: () => driveStub,
  auth: { OAuth2: class {} },
}));
vi.mock("./credentials", () => ({ getDriveAuthFor: async () => ({}) }));

const { describeDriveLocation, resolveSharedDriveId } = await import("./drive");
const { PLATFORM_DRIVE } = await import("./drive-credential");

/** A googleapis error carries its HTTP status on `code`. */
function apiError(code: number) {
  return Object.assign(new Error(`HTTP ${code}`), { code });
}

const notFound = () => Promise.reject(apiError(404));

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
  driveStub.drives.get.mockReset();
  driveStub.files.get.mockReset();
});

describe("describeDriveLocation", () => {
  it("resolves a Shared Drive the service account belongs to", async () => {
    driveStub.drives.get.mockResolvedValue({ data: { id: "drive-1" } });

    expect(await describeDriveLocation(PLATFORM_DRIVE, "drive-1")).toEqual({
      state: "shared-drive",
      sharedDriveId: "drive-1",
    });
    // Answered by the first probe — no need for the second.
    expect(driveStub.files.get).not.toHaveBeenCalled();
  });

  it("resolves a folder inside a Shared Drive to the enclosing drive", async () => {
    // drives.get 404s for a folder id: it is not itself a drive.
    driveStub.drives.get.mockImplementation(notFound);
    driveStub.files.get.mockResolvedValue({ data: { id: "folder-1", driveId: "drive-1" } });

    expect(await describeDriveLocation(PLATFORM_DRIVE, "folder-1")).toEqual({
      state: "shared-drive",
      sharedDriveId: "drive-1",
    });
  });

  it("reports a My Drive folder as my-drive, not as invisible", async () => {
    driveStub.drives.get.mockImplementation(notFound);
    // Visible to the service account, but carries no driveId.
    driveStub.files.get.mockResolvedValue({ data: { id: "folder-1" } });

    expect(await describeDriveLocation(PLATFORM_DRIVE, "folder-1")).toEqual({ state: "my-drive" });
  });

  it("reports an unshared drive as not-visible — the case that was misdiagnosed", async () => {
    driveStub.drives.get.mockImplementation(notFound);
    driveStub.files.get.mockImplementation(notFound);

    expect(await describeDriveLocation(PLATFORM_DRIVE, "folder-1")).toEqual({ state: "not-visible" });
  });

  it("treats a 403 on the file probe as not-visible too", async () => {
    driveStub.drives.get.mockImplementation(notFound);
    driveStub.files.get.mockImplementation(() => Promise.reject(apiError(403)));

    expect(await describeDriveLocation(PLATFORM_DRIVE, "folder-1")).toEqual({ state: "not-visible" });
  });

  it("throws when Drive is unreachable rather than blaming the folder", async () => {
    driveStub.drives.get.mockImplementation(() => Promise.reject(apiError(503)));

    await expect(describeDriveLocation(PLATFORM_DRIVE, "drive-1")).rejects.toThrow();
  });

  it("throws on a failing file probe that is not an access answer", async () => {
    driveStub.drives.get.mockImplementation(notFound);
    driveStub.files.get.mockImplementation(() => Promise.reject(apiError(500)));

    await expect(describeDriveLocation(PLATFORM_DRIVE, "folder-1")).rejects.toThrow();
  });

  // A freshly minted or newly granted service account can fail here at token
  // exchange — before drives.get or files.get is ever reached by Drive itself
  // — while its IAM binding is still propagating. That is a 401/403 like a
  // real access refusal, but waiting a few seconds fixes it, so this must be
  // retried rather than reported as "not shared with us" or "try again".
  it("waits out a 403 that looks like unpropagated IAM, then succeeds", async () => {
    driveStub.drives.get
      .mockRejectedValueOnce(apiError(403))
      .mockRejectedValueOnce(apiError(403))
      .mockResolvedValue({ data: { id: "drive-1" } });

    await expect(
      withFakeTimers(() => describeDriveLocation(PLATFORM_DRIVE, "drive-1"))
    ).resolves.toEqual({ state: "shared-drive", sharedDriveId: "drive-1" });
    expect(driveStub.drives.get).toHaveBeenCalledTimes(3);
  });

  it("gives up once the propagation window is exhausted", async () => {
    driveStub.drives.get.mockRejectedValue(apiError(403));

    await expect(
      withFakeTimers(() => describeDriveLocation(PLATFORM_DRIVE, "drive-1"))
    ).rejects.toThrow(/HTTP 403/);
  });
});

describe("resolveSharedDriveId", () => {
  // The guard callers (drive-scope, the wizard's finalize step) keep the old
  // contract: one id or null, and null for every Drive-side failure, so an
  // unreachable Drive can never read as "yes, this file is in scope".
  it("returns the drive id when there is one", async () => {
    driveStub.drives.get.mockImplementation(notFound);
    driveStub.files.get.mockResolvedValue({ data: { id: "folder-1", driveId: "drive-1" } });

    expect(await resolveSharedDriveId(PLATFORM_DRIVE, "folder-1")).toBe("drive-1");
  });

  it("collapses my-drive, not-visible, and transient errors alike to null", async () => {
    driveStub.drives.get.mockImplementation(notFound);

    driveStub.files.get.mockResolvedValue({ data: { id: "folder-1" } });
    expect(await resolveSharedDriveId(PLATFORM_DRIVE, "folder-1")).toBeNull();

    driveStub.files.get.mockImplementation(notFound);
    expect(await resolveSharedDriveId(PLATFORM_DRIVE, "folder-1")).toBeNull();

    driveStub.files.get.mockImplementation(() => Promise.reject(apiError(500)));
    expect(await resolveSharedDriveId(PLATFORM_DRIVE, "folder-1")).toBeNull();
  });
});
