import { describe, it, expect, vi, beforeEach } from "vitest";
import { incomingAttachmentPath } from "./paths";
import { MissingTenantError } from "./tenant";

const storeCopy = vi.fn();

vi.mock("./tenant-store", () => ({
  tenantStore: async () => ({ copy: (...args: unknown[]) => storeCopy(...args) }),
  storeForRef: async () => ({ copy: (...args: unknown[]) => storeCopy(...args) }),
}));

describe("ingest placement branching", () => {
  it("maps a hosted fileRef to hosted placement and row values with url null", async () => {
    const { fileRef } = await import("./file-ref");
    const { placementFromRef, hostedRowValues } = await import("./files");
    const ref = fileRef({
      driveFileId: null,
      storageKey: "tenants/t1/incoming/attachments/m/s/i/u/a.pdf",
      storageProvider: "neon",
    });
    const placement = placementFromRef(ref);
    expect(placement).toEqual({
      kind: "hosted",
      provider: "neon",
      key: "tenants/t1/incoming/attachments/m/s/i/u/a.pdf",
    });
    expect(hostedRowValues(placement as Extract<typeof placement, { kind: "hosted" }>, 12)).toEqual({
      driveFileId: null,
      storageKey: "tenants/t1/incoming/attachments/m/s/i/u/a.pdf",
      storageProvider: "neon",
      url: null,
      fileSize: 12,
    });
  });

  it("maps a Drive fileRef to existing placement and Drive row values", async () => {
    const { fileRef } = await import("./file-ref");
    const { placementFromRef, driveRowValues } = await import("./files");
    const ref = fileRef({ driveFileId: "drv-9" });
    expect(placementFromRef(ref)).toEqual({ kind: "existing", driveFileId: "drv-9" });
    expect(driveRowValues("drv-9", 40, "https://drive.google.com/file/d/drv-9")).toEqual({
      driveFileId: "drv-9",
      storageKey: null,
      storageProvider: null,
      url: "https://drive.google.com/file/d/drv-9",
      fileSize: 40,
    });
  });

  it("keeps hosted columns when committing Drive during migrate", async () => {
    const { driveMigrateCommitValues, clearHostedColumns } = await import("./files");
    expect(driveMigrateCommitValues("drv-9", 40, "https://drive.google.com/file/d/drv-9")).toEqual({
      driveFileId: "drv-9",
      url: "https://drive.google.com/file/d/drv-9",
      fileSize: 40,
    });
    expect(clearHostedColumns()).toEqual({ storageKey: null, storageProvider: null });
  });
});

describe("copyStoredFile hosted", () => {
  beforeEach(() => {
    storeCopy.mockReset();
    storeCopy.mockImplementation(async (_from: string, to: string) => ({ key: to }));
  });

  it("copies bytes to a key under the destination meeting, not the source", async () => {
    const { copyStoredFile } = await import("./files");
    const destKey = incomingAttachmentPath({
      tenantId: "t1",
      meetingId: "dest-meeting",
      sectionId: "dest-section",
      itemId: "dest-item",
      uploadId: "copy-1",
      fileName: "memo.pdf",
    });
    const copied = await copyStoredFile(
      {
        kind: "hosted",
        provider: "neon",
        key: "tenants/t1/incoming/attachments/src-meeting/src-section/src-item/u/memo.pdf",
      },
      "t1",
      { fileName: "memo.pdf", hostedKey: destKey }
    );
    expect(storeCopy).toHaveBeenCalledWith(
      "tenants/t1/incoming/attachments/src-meeting/src-section/src-item/u/memo.pdf",
      destKey
    );
    expect(copied).toEqual({ kind: "hosted", provider: "neon", key: destKey });
    expect(destKey).toContain("dest-meeting");
    expect(destKey).not.toContain("src-meeting");
  });

  it("throws MissingTenantError instead of copying under tenants/null", async () => {
    const { copyStoredFile } = await import("./files");
    await expect(
      copyStoredFile(
        {
          kind: "hosted",
          provider: "neon",
          key: "tenants/t1/incoming/attachments/m/s/i/u/a.pdf",
        },
        "",
        { fileName: "a.pdf" }
      )
    ).rejects.toBeInstanceOf(MissingTenantError);
    expect(storeCopy).not.toHaveBeenCalled();
  });
});
