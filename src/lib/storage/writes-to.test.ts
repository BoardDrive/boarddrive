import { describe, it, expect } from "vitest";
import { inferFileWritesToFromValues } from "./writes-to";

describe("inferFileWritesToFromValues", () => {
  it("returns an explicit hosted setting even when Drive is configured", () => {
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: "hosted",
        driveRootFolderId: "folder-1",
      })
    ).toBe("hosted");
  });

  it("returns an explicit drive setting", () => {
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: "drive",
        driveRootFolderId: null,
      })
    ).toBe("drive");
  });

  it("infers drive for existing tenants that already have a Drive folder", () => {
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: null,
        driveRootFolderId: "folder-1",
      })
    ).toBe("drive");
  });

  it("infers hosted when nothing is configured", () => {
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: null,
        driveRootFolderId: null,
      })
    ).toBe("hosted");
  });

  it("would flip to drive if a folder is saved before fileWritesTo is persisted", () => {
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: null,
        driveRootFolderId: "folder-1",
      })
    ).toBe("drive");
    expect(
      inferFileWritesToFromValues({
        fileWritesTo: "hosted",
        driveRootFolderId: "folder-1",
      })
    ).toBe("hosted");
  });
});
