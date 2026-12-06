import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Does this PDF have a text layer?" is asked of the first few characters of
 * the extracted text. It used to read exactly the minimum (50) and then trim,
 * so a PDF whose 50th character was whitespace was reported as having no
 * readable text — however much text followed.
 */

let pdfText = "";
vi.mock("pdf-parse", () => ({
  PDFParse: class {
    async getText() {
      return { text: pdfText };
    }
    async destroy() {}
  },
}));
vi.mock("mammoth", () => ({}));
vi.mock("exceljs", () => ({ default: {} }));
vi.mock("pdfjs-dist/build/pdf.worker.mjs", () => ({}));
vi.mock("@/lib/privacy/redact", () => ({ redactPii: vi.fn() }));
vi.mock("./ocr", () => ({ ocrPdfWithDocumentAI: vi.fn() }));

import { isFileTextExtractable } from "./text-extractor";

const check = () => isFileTextExtractable(Buffer.from("%PDF"), "application/pdf", "x.pdf");

beforeEach(() => {
  pdfText = "";
});

describe("isFileTextExtractable (PDF)", () => {
  it("accepts a PDF whose 50th character is a space", async () => {
    // 49 characters, a space, then plenty more: the old 50-character slice
    // trimmed to 49 and rejected this.
    pdfText = "Student Services Referral Summary\nTEST DOCUMENT — every person below is fictional.";
    expect(pdfText[49]).toBe(" ");
    expect(await check()).toBe(true);
  });

  it("accepts a PDF whose 50th character is a line break", async () => {
    pdfText = "A".repeat(49) + "\n" + "more text follows on the next line, plenty of it";
    expect(await check()).toBe(true);
  });

  it("accepts text that starts with whitespace", async () => {
    pdfText = "\n\n   " + "Board of Education regular meeting agenda, October 30, 2026";
    expect(await check()).toBe(true);
  });

  it("still rejects a PDF with no real text layer", async () => {
    pdfText = "";
    expect(await check()).toBe(false);
    pdfText = "\n \n \t";
    expect(await check()).toBe(false);
  });

  it("still rejects a PDF with only a few characters of text", async () => {
    pdfText = "Page 1\n\n12\n";
    expect(await check()).toBe(false);
  });
});
