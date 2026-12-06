import { describe, expect, it } from "vitest";
import { extractDriveFolderId } from "./drive-folder-id";

/**
 * Admins paste the Drive address bar, not the id — and both surfaces that
 * accept a folder by hand (the settings folder field, the Connect Google Drive
 * modal) feed whatever comes out of this straight into a save that either
 * probes a real folder or fails on a nonsense id. The URL shapes below are the
 * ones Drive actually produces, `/u/0/` account prefix included.
 */
describe("extractDriveFolderId", () => {
  it("pulls the id out of a folder URL", () => {
    expect(extractDriveFolderId("https://drive.google.com/drive/folders/1AbC_def-GHI2345")).toBe(
      "1AbC_def-GHI2345"
    );
  });

  it("handles the multi-account /u/N/ prefix", () => {
    expect(extractDriveFolderId("https://drive.google.com/drive/u/2/folders/1AbC_def-GHI2345")).toBe(
      "1AbC_def-GHI2345"
    );
  });

  it("handles the open?id= and file/d/ shapes", () => {
    expect(extractDriveFolderId("https://drive.google.com/open?id=1AbC_def-GHI2345")).toBe(
      "1AbC_def-GHI2345"
    );
    expect(extractDriveFolderId("https://drive.google.com/file/d/1AbC_def-GHI2345/view")).toBe(
      "1AbC_def-GHI2345"
    );
  });

  it("passes a bare id through, trimmed", () => {
    expect(extractDriveFolderId("  1AbC_def-GHI2345  ")).toBe("1AbC_def-GHI2345");
  });

  it("returns empty for empty input, which is how clearing the folder is expressed", () => {
    expect(extractDriveFolderId("   ")).toBe("");
  });
});
