import { beforeEach, describe, expect, it, vi } from "vitest";

const getFileMetadata = vi.fn();
const getTenantSetting = vi.fn();

vi.mock("./drive", () => ({
  getFileMetadata: (...a: unknown[]) => getFileMetadata(...a),
}));
vi.mock("@/lib/settings", () => ({
  getTenantSetting: (...a: unknown[]) => getTenantSetting(...a),
}));

import { isMissingDriveFile } from "./drive-missing-file";

const cred = { kind: "tenant", tenantId: "tenant-1" } as const;

/** The shapes googleapis throws: `code` on GaxiosError, or `response.status`. */
const driveError = (status: number) =>
  Object.assign(new Error(`Drive ${status}`), { code: status, response: { status } });

describe("isMissingDriveFile", () => {
  beforeEach(() => {
    getFileMetadata.mockReset();
    getTenantSetting.mockReset();
    getTenantSetting.mockResolvedValue("root-folder-1");
  });

  it("is true for a 404 when the district's root folder is still visible", async () => {
    getFileMetadata.mockResolvedValue({ id: "root-folder-1" });
    await expect(isMissingDriveFile(driveError(404), cred, "tenant-1")).resolves.toBe(true);
    expect(getTenantSetting).toHaveBeenCalledWith("driveRootFolderId", "tenant-1");
    expect(getFileMetadata).toHaveBeenCalledWith(cred, "root-folder-1");
  });

  it("reads the status from response.status too", async () => {
    getFileMetadata.mockResolvedValue({ id: "root-folder-1" });
    const err = Object.assign(new Error("x"), { response: { status: 404 } });
    await expect(isMissingDriveFile(err, cred, "tenant-1")).resolves.toBe(true);
  });

  it("is false when the root folder is not visible either (access lost, not a deleted file)", async () => {
    getFileMetadata.mockRejectedValue(driveError(404));
    await expect(isMissingDriveFile(driveError(404), cred, "tenant-1")).resolves.toBe(false);
  });

  it("is false when the district has no root folder to check against", async () => {
    getTenantSetting.mockResolvedValue(null);
    await expect(isMissingDriveFile(driveError(404), cred, "tenant-1")).resolves.toBe(false);
    expect(getFileMetadata).not.toHaveBeenCalled();
  });

  it("is false for any failure that is not a 404, without probing Drive", async () => {
    for (const err of [driveError(403), driveError(500), new Error("socket hang up")]) {
      await expect(isMissingDriveFile(err, cred, "tenant-1")).resolves.toBe(false);
    }
    expect(getFileMetadata).not.toHaveBeenCalled();
  });
});
