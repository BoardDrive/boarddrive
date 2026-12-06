import { describe, it, expect } from "vitest";
import {
  IMMUTABLE_ATTACHMENT_FIELDS,
  immutableAttachmentWriteError,
} from "./immutable-fields";

describe("immutable attachment fields", () => {
  it("rejects storageKey and storageProvider on PUT", () => {
    expect(IMMUTABLE_ATTACHMENT_FIELDS).toEqual(
      expect.arrayContaining(["storageKey", "storageProvider", "driveFileId"])
    );
    expect(immutableAttachmentWriteError({ storageKey: "tenants/other/x" })).toMatch(
      /storageKey/
    );
    expect(immutableAttachmentWriteError({ storageProvider: "vercel_blob" })).toMatch(
      /storageProvider/
    );
    expect(immutableAttachmentWriteError({ fileName: "ok.pdf" })).toBeNull();
  });
});
