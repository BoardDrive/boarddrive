import { describe, it, expect } from "vitest";
import { HTML_PASTE_MIME } from "@/lib/types";
import { fileRef, hasStoredBytes, isPdfMergeable, isExternalLink } from "./file-ref";

describe("fileRef", () => {
  it("prefers Drive when both backends are set", () => {
    const ref = fileRef({
      driveFileId: "drive-1",
      storageKey: "tenants/t1/incoming/attachments/a/b/c/u/file.pdf",
      storageProvider: "vercel_blob",
    });
    expect(ref).toEqual({ kind: "drive", driveFileId: "drive-1" });
  });

  it("treats a just-confirmed hosted upload as stored bytes without a Drive id", () => {
    expect(
      hasStoredBytes({
        driveFileId: null,
        storageKey: "tenants/t1/incoming/attachments/m/s/i/u/packet.pdf",
        storageProvider: "vercel_blob",
      })
    ).toBe(true);
    expect(hasStoredBytes({ driveFileId: null, storageKey: null })).toBe(false);
  });

  it("returns hosted when only storage columns are set", () => {
    const ref = fileRef({
      driveFileId: null,
      storageKey: "tenants/t1/incoming/attachments/a/b/c/u/file.pdf",
      storageProvider: "vercel_blob",
    });
    expect(ref).toEqual({
      kind: "hosted",
      provider: "vercel_blob",
      key: "tenants/t1/incoming/attachments/a/b/c/u/file.pdf",
    });
  });

  it("treats html paste and external links as non-stored bytes", () => {
    expect(hasStoredBytes({ htmlContent: "<p>hi</p>", mimeType: HTML_PASTE_MIME })).toBe(false);
    expect(fileRef({ htmlContent: "<p>hi</p>", mimeType: HTML_PASTE_MIME })?.kind).toBe("html");
    expect(isExternalLink({ url: "https://example.com", driveFileId: null })).toBe(true);
    expect(hasStoredBytes({ url: "https://example.com" })).toBe(false);
  });

  it("marks PDFs mergeable when bytes live on either backend", () => {
    expect(
      isPdfMergeable({
        mimeType: "application/pdf",
        storageKey: "tenants/t1/incoming/x.pdf",
        storageProvider: "vercel_blob",
      })
    ).toBe(true);
    expect(isPdfMergeable({ mimeType: "application/pdf", url: "https://example.com" })).toBe(false);
  });

  it("serves hosted bytes before an external link when both are present", () => {
    const ref = fileRef({
      driveFileId: null,
      storageKey: "tenants/t1/incoming/attachments/a/b/c/u/file.pdf",
      storageProvider: "vercel_blob",
      url: "https://evil.example/redirect",
    });
    expect(ref?.kind).toBe("hosted");
  });

  it("returns null when no backend, url, or html is set", () => {
    expect(fileRef({ driveFileId: null, storageKey: null, url: null })).toBeNull();
  });

  it("serve-route kinds are hosted, then drive, then link, else 404", () => {
    const kind = (row: Parameters<typeof fileRef>[0]) => fileRef(row)?.kind ?? "404";
    expect(
      kind({
        storageKey: "tenants/t1/incoming/a.pdf",
        storageProvider: "vercel_blob",
        url: "https://evil.example",
      })
    ).toBe("hosted");
    expect(kind({ driveFileId: "drv-1", storageKey: "tenants/t1/incoming/a.pdf", storageProvider: "vercel_blob" })).toBe(
      "drive"
    );
    expect(kind({ url: "https://example.com" })).toBe("link");
    expect(kind({ driveFileId: null, storageKey: null, url: null })).toBe("404");
  });
});
