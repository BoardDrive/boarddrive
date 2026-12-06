import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const getFileMetadata = vi.fn();
const downloadFileStream = vi.fn();

vi.mock("./drive", () => ({
  getFileMetadata: (...a: unknown[]) => getFileMetadata(...a),
  downloadFileStream: (...a: unknown[]) => downloadFileStream(...a),
}));

import { serveDriveFileWithRange } from "./serve-drive-file";

const notFound = () =>
  Object.assign(new Error("File not found"), { code: 404, response: { status: 404 } });

function rangeRequest(): NextRequest {
  return { method: "GET", headers: new Headers({ range: "bytes=0-99" }) } as unknown as NextRequest;
}

describe("serveDriveFileWithRange on a file Drive cannot find", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    getFileMetadata.mockReset();
    downloadFileStream.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it("passes the 404 to the caller instead of logging it and serving a guessed size", async () => {
    getFileMetadata.mockRejectedValue(notFound());
    await expect(
      serveDriveFileWithRange({
        request: rangeRequest(),
        cred: { kind: "tenant", tenantId: "tenant-1" },
        driveFileId: "missing-file-404",
        fileSize: 1234,
        contentType: "application/pdf",
        disposition: "inline",
        cacheControl: "private, no-store",
      })
    ).rejects.toMatchObject({ code: 404 });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(downloadFileStream).not.toHaveBeenCalled();
  });

  it("still logs and falls back to the recorded size when the metadata call fails otherwise", async () => {
    getFileMetadata.mockRejectedValue(Object.assign(new Error("backend error"), { code: 500 }));
    downloadFileStream.mockResolvedValue({ stream: new ReadableStream(), contentLength: "100" });
    const res = await serveDriveFileWithRange({
      request: rangeRequest(),
      cred: { kind: "tenant", tenantId: "tenant-1" },
      driveFileId: "flaky-file-500",
      fileSize: 1234,
      contentType: "application/pdf",
      disposition: "inline",
      cacheControl: "private, no-store",
    });
    expect(res.status).toBe(206);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
