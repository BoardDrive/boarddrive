import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { exportPlanFor } from "./migrate-to-hosted";
import { restoredAttachmentPath, restoredMinutesPath } from "./paths";

describe("exportPlanFor", () => {
  it("exports a Google Doc as PDF", () => {
    expect(
      exportPlanFor("application/vnd.google-apps.document", "Board Report")
    ).toEqual({ mimeType: "application/pdf", fileName: "Board Report.pdf" });
  });

  it("exports a Google Sheet as XLSX", () => {
    expect(
      exportPlanFor("application/vnd.google-apps.spreadsheet", "Budget")
    ).toEqual({
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      fileName: "Budget.xlsx",
    });
  });

  it("does not double up an extension the name already carries", () => {
    expect(
      exportPlanFor("application/vnd.google-apps.presentation", "Slides.PDF")?.fileName
    ).toBe("Slides.PDF");
  });

  it("leaves ordinary files alone so they cross byte for byte", () => {
    expect(exportPlanFor("application/pdf", "agenda.pdf")).toBeNull();
    expect(exportPlanFor("image/png", "logo.png")).toBeNull();
    expect(
      exportPlanFor(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "minutes.docx"
      )
    ).toBeNull();
  });
});

describe("restored object keys", () => {
  it("are deterministic, so an interrupted run overwrites its own orphan", () => {
    const args = { tenantId: "t1", attachmentId: "a1", fileName: "Board Report.pdf" };
    expect(restoredAttachmentPath(args)).toBe(restoredAttachmentPath(args));
  });

  it("stay inside the tenant prefix that assertKeyForTenant enforces", () => {
    expect(
      restoredAttachmentPath({ tenantId: "t1", attachmentId: "a1", fileName: "x.pdf" })
    ).toMatch(/^tenants\/t1\//);
    expect(
      restoredMinutesPath({ tenantId: "t1", minutesFileId: "m1", fileName: "x.pdf" })
    ).toMatch(/^tenants\/t1\//);
  });

  it("sanitizes the file name into the key", () => {
    expect(
      restoredAttachmentPath({
        tenantId: "t1",
        attachmentId: "a1",
        fileName: "../../etc/passwd",
      })
    ).toBe("tenants/t1/restored/attachments/a1/passwd");
  });

  it("avoids the incoming/ prefix the orphan sweep deletes from", () => {
    // The sweep in /api/cron/storage-orphans deletes anything under
    // incoming/ older than a day with no row pointing at it. These objects
    // are written BEFORE their row is committed, so they must not live there.
    const key = restoredAttachmentPath({
      tenantId: "t1",
      attachmentId: "a1",
      fileName: "x.pdf",
    });
    expect(key).not.toContain("/incoming/");
  });
});

describe("the Drive → hosted commit is a single statement", () => {
  /**
   * A row with BOTH storageKey and driveFileId set is how migrate-to-drive.ts
   * recognises its own crash window, and its sweep resolves that state by
   * DELETING the blob. If this migration ever commits in two phases it
   * produces the identical state with the opposite intended resolution, and a
   * district that has run both directions loses files.
   *
   * Source-level because the invariant is about the shape of the write, not
   * its result: one `.set()` per row, carrying hostedRowValues — which nulls
   * driveFileId in the same statement that sets the hosted columns.
   */
  const source = readFileSync(
    join(process.cwd(), "src/lib/storage/migrate-to-hosted.ts"),
    "utf8"
  );

  it("never clears driveFileId in a statement of its own", () => {
    expect(source).not.toContain("clearHostedColumns");
    expect(source).not.toContain("driveMigrateCommitValues");
  });

  it("commits through hostedRowValues, which nulls driveFileId with the write", () => {
    expect(source).toContain("hostedRowValues");
    expect((source.match(/\.set\(\{/g) ?? []).length).toBe(2);
  });

  it("never deletes the district's Drive file", () => {
    // The source is the district's own record in their own Drive. Copy, never
    // move — see the module comment.
    expect(source).not.toContain("deleteFile");
    expect(source).not.toContain("deleteStoredFile");
  });
});
