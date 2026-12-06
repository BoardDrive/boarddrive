import { describe, expect, it } from "vitest";
import { docAccessSettingEnabled, docAccessUrlFor } from "./docaccess";

const hostedPdf = {
  id: "att-1",
  isPrivate: false,
  mimeType: "application/pdf",
  driveFileId: null,
  storageKey: "tenants/t1/incoming/a.pdf",
  storageProvider: "vercel_blob",
  url: undefined,
  htmlContent: null,
};

describe("docAccessUrlFor", () => {
  it("gives a public stored PDF the stable file route under the district prefix", () => {
    expect(docAccessUrlFor(hostedPdf, "/board")).toBe("/board/api/attachments/att-1/file");
  });

  it("accepts a Drive-backed PDF and a mime type with parameters", () => {
    expect(
      docAccessUrlFor(
        { ...hostedPdf, storageKey: null, storageProvider: null, driveFileId: "abc", mimeType: "Application/PDF; charset=binary" },
        "",
      ),
    ).toBe("/api/attachments/att-1/file");
  });

  it("never marks a private attachment", () => {
    expect(docAccessUrlFor({ ...hostedPdf, isPrivate: true }, "/board")).toBeNull();
  });

  it("skips non-PDFs, including Google-native files exported per request", () => {
    expect(docAccessUrlFor({ ...hostedPdf, mimeType: "application/vnd.google-apps.document" }, "")).toBeNull();
    expect(docAccessUrlFor({ ...hostedPdf, mimeType: "image/png" }, "")).toBeNull();
  });

  it("skips external links, which have no stored bytes behind the file route", () => {
    expect(
      docAccessUrlFor(
        { ...hostedPdf, storageKey: null, storageProvider: null, url: "https://example.org/a.pdf" },
        "",
      ),
    ).toBeNull();
  });
});

describe("docAccessSettingEnabled", () => {
  it("is on only for the stored string \"true\"", () => {
    expect(docAccessSettingEnabled("true")).toBe(true);
    expect(docAccessSettingEnabled("false")).toBe(false);
    expect(docAccessSettingEnabled("")).toBe(false);
    expect(docAccessSettingEnabled(null)).toBe(false);
  });
});
