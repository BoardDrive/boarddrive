import { describe, it, expect } from "vitest";
import { leftoverHostedObjectKey } from "./migrate-to-drive";

describe("leftoverHostedObjectKey", () => {
  it("returns the hosted key when Drive is already committed", () => {
    expect(
      leftoverHostedObjectKey({
        driveFileId: "drive-1",
        storageKey: "tenants/t1/incoming/attachments/a/b/c/u/file.pdf",
      })
    ).toBe("tenants/t1/incoming/attachments/a/b/c/u/file.pdf");
  });

  it("returns null when either backend is missing", () => {
    expect(
      leftoverHostedObjectKey({
        driveFileId: null,
        storageKey: "tenants/t1/incoming/x.pdf",
      })
    ).toBeNull();
    expect(
      leftoverHostedObjectKey({
        driveFileId: "drive-1",
        storageKey: null,
      })
    ).toBeNull();
  });
});
