import { describe, expect, it, vi } from "vitest";

/**
 * pdfjs prints three canvas-probe warnings as it loads on a serverless
 * instance. `importPdfParse` drops exactly those, passes everything else
 * through, and puts the console back.
 */

vi.mock("pdf-parse", () => {
  // Runs when the module is first imported, as pdfjs's load-time probe does.
  console.warn('Warning: Cannot load "@napi-rs/canvas" package: "Error: Cannot find module \'@napi-rs/canvas\'".');
  console.warn("Warning: Cannot polyfill `ImageData`, rendering may be broken.");
  console.warn("Warning: Cannot polyfill `Path2D`, rendering may be broken.");
  console.warn("Warning: something else pdfjs wants us to see");
  return { PDFParse: class {} };
});
vi.mock("mammoth", () => ({}));
vi.mock("exceljs", () => ({ default: {} }));
vi.mock("pdfjs-dist/build/pdf.worker.mjs", () => ({}));
vi.mock("@/lib/privacy/redact", () => ({ redactPii: vi.fn() }));
vi.mock("./ocr", () => ({ ocrPdfWithDocumentAI: vi.fn() }));

import { importPdfParse } from "./text-extractor";

describe("importPdfParse", () => {
  it("drops the canvas-probe warnings, keeps other output, and restores the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const mod = await importPdfParse();

    expect(mod.PDFParse).toBeDefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("Warning: something else pdfjs wants us to see");
    expect(console.warn).toBe(warn);
  });

  it("returns the same module on later calls", async () => {
    expect(await importPdfParse()).toBe(await importPdfParse());
  });
});
