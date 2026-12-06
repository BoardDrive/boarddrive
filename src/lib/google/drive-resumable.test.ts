import { describe, expect, it } from "vitest";
import { withSupportsAllDrivesOnResumableUri } from "./drive";

describe("withSupportsAllDrivesOnResumableUri", () => {
  it("adds supportsAllDrives when missing", () => {
    const uri =
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc";
    const out = withSupportsAllDrivesOnResumableUri(uri);
    expect(out).toContain("supportsAllDrives=true");
    expect(out).toContain("upload_id=abc");
  });

  it("replaces supportsAllDrives when already present", () => {
    const uri =
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=false&upload_id=abc";
    const out = withSupportsAllDrivesOnResumableUri(uri);
    expect(out).toContain("supportsAllDrives=true");
    expect(out).not.toContain("supportsAllDrives=false");
  });
});
