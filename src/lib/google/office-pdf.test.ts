import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Word/Excel/PowerPoint previews for files kept in Drive.
 *
 * The viewer used to frame `drive.google.com/file/d/{id}/preview`, which loads
 * as the reader's own Google account. Only the district's service account is a
 * member of its Shared Drive, so everyone else got Drive's "Request access"
 * page — most visibly on emailed attachments, which are often .docx. The fix
 * converts the file to PDF server-side, under the district's credential.
 */

const driveStub = {
  files: { copy: vi.fn(), export: vi.fn(), delete: vi.fn(), update: vi.fn() },
};

vi.mock("@googleapis/drive", () => ({
  drive: () => driveStub,
  auth: { OAuth2: class {} },
}));
vi.mock("./credentials", () => ({ getDriveAuthFor: async () => ({}) }));

const { exportOfficeFileAsPdf } = await import("./drive");
const { officePdfFor, clearOfficePdfCache } = await import("./office-pdf");
const { PLATFORM_DRIVE } = await import("./drive-credential");
const { isConvertibleOfficeType } = await import("@/lib/office-preview");

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7 fake").buffer;

beforeEach(() => {
  clearOfficePdfCache();
  for (const fn of Object.values(driveStub.files)) fn.mockReset();
  driveStub.files.copy.mockResolvedValue({ data: { id: "copy-1" } });
  driveStub.files.export.mockResolvedValue({ data: PDF_BYTES });
  driveStub.files.delete.mockResolvedValue({});
  driveStub.files.update.mockResolvedValue({});
});

describe("isConvertibleOfficeType", () => {
  it("covers the Office types the upload dialog accepts", () => {
    for (const t of [
      "application/msword",
      DOCX,
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ]) {
      expect(isConvertibleOfficeType(t)).toBe(true);
    }
  });

  it("leaves PDFs, images and inherited object keys alone", () => {
    expect(isConvertibleOfficeType("application/pdf")).toBe(false);
    expect(isConvertibleOfficeType("image/png")).toBe(false);
    expect(isConvertibleOfficeType("constructor")).toBe(false);
  });
});

describe("exportOfficeFileAsPdf", () => {
  it("copies as a Google type, exports PDF, and removes the copy", async () => {
    const pdf = await exportOfficeFileAsPdf(PLATFORM_DRIVE, "src-1", DOCX);

    expect(pdf.toString()).toBe("%PDF-1.7 fake");
    const copyArgs = driveStub.files.copy.mock.calls[0][0];
    expect(copyArgs.fileId).toBe("src-1");
    expect(copyArgs.supportsAllDrives).toBe(true);
    expect(copyArgs.requestBody.mimeType).toBe("application/vnd.google-apps.document");
    // No parents: the copy stays in the source's Shared Drive folder, since a
    // service account has no storage of its own.
    expect(copyArgs.requestBody.parents).toBeUndefined();
    expect(driveStub.files.export.mock.calls[0][0]).toEqual({
      fileId: "copy-1",
      mimeType: "application/pdf",
    });
    expect(driveStub.files.delete).toHaveBeenCalledWith({ fileId: "copy-1", supportsAllDrives: true });
  });

  it("still removes the copy when the export fails", async () => {
    driveStub.files.export.mockRejectedValue(new Error("export failed"));
    await expect(exportOfficeFileAsPdf(PLATFORM_DRIVE, "src-1", DOCX)).rejects.toThrow("export failed");
    expect(driveStub.files.delete).toHaveBeenCalledWith({ fileId: "copy-1", supportsAllDrives: true });
  });

  it("refuses a type Drive cannot convert", async () => {
    await expect(exportOfficeFileAsPdf(PLATFORM_DRIVE, "src-1", "application/pdf")).rejects.toThrow();
    expect(driveStub.files.copy).not.toHaveBeenCalled();
  });
});

describe("officePdfFor", () => {
  it("converts once per file, including concurrent opens", async () => {
    await Promise.all([
      officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX),
      officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX),
    ]);
    await officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX);
    expect(driveStub.files.copy).toHaveBeenCalledTimes(1);
  });

  it("keys on the tenant as well as the file", async () => {
    await officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX);
    await officePdfFor(PLATFORM_DRIVE, "t2", "src-1", DOCX);
    expect(driveStub.files.copy).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    driveStub.files.export.mockRejectedValueOnce(new Error("transient"));
    await expect(officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX)).rejects.toThrow("transient");
    await officePdfFor(PLATFORM_DRIVE, "t1", "src-1", DOCX);
    expect(driveStub.files.copy).toHaveBeenCalledTimes(2);
  });
});

describe("document viewer", () => {
  it("never frames Google's own preview, which needs the reader's Drive access", () => {
    const source = readFileSync(join(process.cwd(), "src/components/document-viewer.tsx"), "utf8");
    expect(source).not.toContain("drive.google.com/file/d/");
    expect(source).toContain("OFFICE_PDF_PARAM");
  });
});
