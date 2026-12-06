import { describe, expect, it } from "vitest";
import { FALLBACK_MIME_TYPE, isInlineSafeType, storedMimeType } from "./content-type";

describe("storedMimeType", () => {
  it("is decided by the file name, case-insensitively", () => {
    expect(storedMimeType("Agenda.PDF")).toBe("application/pdf");
    expect(storedMimeType("photo.JPeg")).toBe("image/jpeg");
    expect(storedMimeType("budget.xlsx")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    expect(storedMimeType("notes.txt")).toBe("text/plain");
  });

  it("uses the last extension, so a double extension cannot pick the type", () => {
    expect(storedMimeType("report.pdf.xml")).toBe(FALLBACK_MIME_TYPE);
    expect(storedMimeType("x.svg.png")).toBe("image/png");
  });

  it("gives active and unknown types the fallback, whatever the client claimed", () => {
    for (const name of ["a.svg", "a.html", "a.xhtml", "a.xml", "a.foo", "noextension", ".pdf", "dir.pdf/file", ""]) {
      expect(storedMimeType(name, "application/x-foo+xml")).toBe(FALLBACK_MIME_TYPE);
    }
  });

  it("ignores a hostile declaration when the name decides", () => {
    expect(storedMimeType("evil.pdf", "application/x-foo+xml")).toBe("application/pdf");
    expect(storedMimeType("evil.png", "text/html")).toBe("image/png");
  });

  it("falls back to a passive declared type only when the name has no known extension", () => {
    expect(storedMimeType("Agenda", "application/pdf")).toBe("application/pdf");
    expect(storedMimeType("Agenda", "application/pdf; charset=binary")).toBe("application/pdf");
    expect(storedMimeType("Agenda", "application/x-foo+xml")).toBe(FALLBACK_MIME_TYPE);
    expect(storedMimeType("Agenda", "image/svg+xml")).toBe(FALLBACK_MIME_TYPE);
    expect(storedMimeType("Agenda", "text/html")).toBe(FALLBACK_MIME_TYPE);
    expect(storedMimeType("Agenda", null)).toBe(FALLBACK_MIME_TYPE);
  });

  it("reads only the final path segment", () => {
    expect(storedMimeType("C:\\fakepath\\minutes.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
  });
});

describe("isInlineSafeType", () => {
  it("allows the passive types the viewer shows", () => {
    for (const t of ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain", "text/csv", "application/octet-stream", "application/pdf; charset=binary", "APPLICATION/PDF"]) {
      expect(isInlineSafeType(t)).toBe(true);
    }
  });

  it("refuses every kind of active document, including any +xml subtype", () => {
    for (const t of [
      "image/svg+xml",
      "text/html",
      "application/xhtml+xml",
      "text/xml",
      "application/xml",
      "application/x-foo+xml",
      "application/rss+xml",
      "application/vnd.foo+xml",
      "text/javascript",
      "application/javascript",
      "application/x-shockwave-flash",
      "multipart/related",
      "",
    ]) {
      expect(isInlineSafeType(t)).toBe(false);
    }
    expect(isInlineSafeType(null)).toBe(false);
    expect(isInlineSafeType(undefined)).toBe(false);
  });
});
