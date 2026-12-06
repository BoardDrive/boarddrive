import * as mammoth from "mammoth";
import ExcelJS from "exceljs";
// @ts-expect-error - pdfjs ships no types for the worker module
import * as pdfjsWorker from "pdfjs-dist/build/pdf.worker.mjs";
import { DEFAULT_TEXT_EXTRACT_CHARS, DEFAULT_TEXT_EXTRACT_PAGES } from "@/lib/constants";
import { redactPii } from "@/lib/privacy/redact";
import { ocrPdfWithDocumentAI } from "./ocr";
import { fileLogLabel } from "@/lib/attachments/filename";

// Eagerly expose pdfjs's worker module as `globalThis.pdfjsWorker`. pdfjs's
// "fake worker" path (used in Node) checks this global before doing a dynamic
// `import(workerSrc)` that resolves a path inside node_modules — that dynamic
// resolution can't be followed by Next.js's file tracer, so the worker file is
// missing from some serverless function bundles (notably Workflow step
// functions). A static import is traced normally and gets bundled alongside
// text-extractor.ts wherever it's used.
/* eslint-disable @typescript-eslint/no-explicit-any */
(globalThis as any).pdfjsWorker = pdfjsWorker;
/* eslint-enable @typescript-eslint/no-explicit-any */

const DEFAULT_MAX_CHARS = DEFAULT_TEXT_EXTRACT_CHARS;
const DEFAULT_MAX_PDF_PAGES = DEFAULT_TEXT_EXTRACT_PAGES;

interface ExtractOptions {
  maxChars?: number;
  maxPages?: number; // PDF only
}

// PPTX/PPT have no text extractor — flag them as non-extractable
const NON_EXTRACTABLE_MIME_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint",
]);

// Minimum characters of extracted text to consider a PDF "text-bearing"
const PDF_MIN_TEXT_CHARS = 50;

// How much of the text layer the "is there a text layer" check reads before
// trimming. It must be well above PDF_MIN_TEXT_CHARS: reading exactly that many
// characters and then trimming made the answer depend on whether the 50th
// character happened to be a space or a line break, so about one real,
// perfectly readable PDF in six was reported as having no text.
const PDF_CHECK_WINDOW_CHARS = PDF_MIN_TEXT_CHARS * 4;

/**
 * Returns true if the file has a text layer that assistive devices can read.
 * Returns false for image-only PDFs, unsupported presentation formats, etc.
 * Image files (image/*) are excluded — they're intentionally visual and
 * a missing text layer is expected, not an accessibility defect.
 */
export async function isFileTextExtractable(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<boolean> {
  if (NON_EXTRACTABLE_MIME_TYPES.has(mimeType)) return false;

  if (mimeType === "application/pdf") {
    try {
      // allowOcr: false is load-bearing, not an optimization. This check runs
      // in ingestAttachment BEFORE the AI-consent gate is evaluated, so an OCR
      // call from here would ship a scanned PDF to Google Document AI even when
      // the uploader declined AI processing. The question here is only "does
      // this PDF have a text layer" — OCR would answer a different question and
      // disclose the document to do it.
      const text = await extractPdf(buffer, PDF_CHECK_WINDOW_CHARS, 2, false);
      return text.trim().length >= PDF_MIN_TEXT_CHARS;
    } catch (err) {
      console.error(`[text-extractor] PDF extractability check failed for ${fileLogLabel(fileName)}:`, err);
      return false;
    }
  }

  // All other extractable types (DOCX, XLSX, CSV, plain text) are presumed accessible
  return true;
}

/**
 * Load pdf-parse (and install the DOMMatrix polyfill it needs) ahead of the
 * first upload on this server instance. Both normally happen lazily inside
 * `extractPdf`, which puts the module load on the upload's critical path.
 */
export async function warmTextExtractor(): Promise<void> {
  ensureDomMatrixPolyfill();
  await importPdfParse();
}

// pdfjs-dist probes for optional canvas support as it loads and prints one
// warning per missing piece. We only read text, never render, and the probe
// cannot succeed on Vercel (the native module is not traced into the bundle),
// so these three lines are noise: production logs show extraction returning
// text and redaction running normally on the same invocations. Match the exact
// messages only; anything else pdfjs says still gets through.
const PDFJS_CANVAS_NOISE = [
  /^Warning: Cannot load "@napi-rs\/canvas" package/,
  /^Warning: Cannot polyfill `(?:ImageData|Path2D)`/,
];

type PdfParseModule = typeof import("pdf-parse");
let pdfParseModule: Promise<PdfParseModule> | null = null;

/**
 * Import pdf-parse once per instance with pdfjs's canvas-probe warnings
 * dropped. Every pdf-parse caller goes through here so the filter lives in one
 * place; the console is restored as soon as the import settles.
 */
export function importPdfParse(): Promise<PdfParseModule> {
  if (pdfParseModule) return pdfParseModule;
  const methods = ["log", "warn", "error"] as const;
  const originals = methods.map((m) => console[m]);
  methods.forEach((m, i) => {
    console[m] = (...args: unknown[]) => {
      if (typeof args[0] === "string" && PDFJS_CANVAS_NOISE.some((re) => re.test(args[0] as string))) return;
      originals[i].apply(console, args);
    };
  });
  pdfParseModule = import("pdf-parse")
    .catch((err) => {
      pdfParseModule = null; // let a later call retry rather than cache the failure
      throw err;
    })
    .finally(() => {
      methods.forEach((m, i) => {
        console[m] = originals[i];
      });
    });
  return pdfParseModule;
}

/**
 * Extract text from a file buffer.
 * Returns null for unsupported file types (e.g. images).
 *
 * Default limits (3 000 chars, 2 PDF pages) suit file labeling.
 * Pass higher limits for summary generation.
 *
 * Output always runs through in-process PII redaction (see ./redact). That pass
 * fails CLOSED: if it cannot run, this throws RedactionFailedError rather than
 * returning unredacted text. Callers must not catch and fall back to the raw
 * string — the point is that nothing leaves unredacted.
 */
export async function extractTextFromFile(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
  options?: ExtractOptions
): Promise<string | null> {
  const text = await extractRawText(buffer, mimeType, fileName, options);
  if (text === null) return null;
  return redactPii(text);
}

/**
 * Extract text WITHOUT redacting it. The result is UNREDACTED document content
 * and must go through `redactPii` before it leaves the process — to a model, a
 * workflow payload, a log line, or storage. Prefer `extractTextFromFile`, which
 * does that for you.
 *
 * This exists for the one caller that needs the raw text to redact it in
 * pieces: upload ingest parses a PDF once, redacts only the short slice the
 * file description needs before the model call, and redacts the full text for
 * the summary workflow while that call is in flight. Same limits, same OCR
 * behaviour as `extractTextFromFile` — so, like it, call this only on a path
 * where the uploader consented to AI processing.
 */
export async function extractRawTextForRedaction(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
  options?: ExtractOptions
): Promise<string | null> {
  return extractRawText(buffer, mimeType, fileName, options);
}

async function extractRawText(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
  options?: ExtractOptions
): Promise<string | null> {
  const maxChars = options?.maxChars ?? DEFAULT_MAX_CHARS;
  const maxPages = options?.maxPages ?? DEFAULT_MAX_PDF_PAGES;

  try {
    if (mimeType === "application/pdf") {
      return await extractPdf(buffer, maxChars, maxPages);
    }

    if (
      mimeType ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      mimeType === "application/msword"
    ) {
      return await extractDocx(buffer, maxChars);
    }

    if (
      mimeType ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
      mimeType === "application/vnd.ms-excel" ||
      mimeType === "text/csv"
    ) {
      return await extractSpreadsheet(buffer, maxChars);
    }

    if (mimeType.startsWith("text/")) {
      return buffer.toString("utf-8").slice(0, maxChars);
    }

    return null;
  } catch (err) {
    console.error(`[text-extractor] Text extraction failed for ${fileLogLabel(fileName)}:`, err);
    return null;
  }
}

/**
 * DOMMatrix polyfill for Node.js:
 * pdfjs-dist (used by pdf-parse) requires DOMMatrix to be globally available at
 * module load time for PDF rendering math (2D affine transforms). Node.js doesn't
 * have DOM APIs, so we provide a minimal 2D matrix implementation that satisfies
 * the library's requirements (multiply, translate, scale, rotate, inverse).
 *
 * Exported so other pdf-parse callers (src/ee/policies/pdf-pages.ts) install the
 * same polyfill instead of duplicating it.
 */
export function ensureDomMatrixPolyfill(): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  if (typeof (globalThis as any).DOMMatrix === "undefined") {
    (globalThis as any).DOMMatrix = class DOMMatrix {
      a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
      m11 = 1; m12 = 0; m13 = 0; m14 = 0;
      m21 = 0; m22 = 1; m23 = 0; m24 = 0;
      m31 = 0; m32 = 0; m33 = 1; m34 = 0;
      m41 = 0; m42 = 0; m43 = 0; m44 = 1;
      is2D = true; isIdentity = true;
      constructor(init?: number[]) {
        if (Array.isArray(init) && init.length === 6) {
          [this.a, this.b, this.c, this.d, this.e, this.f] = init;
          this.m11 = this.a; this.m12 = this.b;
          this.m21 = this.c; this.m22 = this.d;
          this.m41 = this.e; this.m42 = this.f;
        }
      }
      multiply(o: any) {
        return new (globalThis as any).DOMMatrix([
          this.a * o.a + this.c * o.b,
          this.b * o.a + this.d * o.b,
          this.a * o.c + this.c * o.d,
          this.b * o.c + this.d * o.d,
          this.a * o.e + this.c * o.f + this.e,
          this.b * o.e + this.d * o.f + this.f,
        ]);
      }
      translate(tx = 0, ty = 0) {
        return new (globalThis as any).DOMMatrix([this.a, this.b, this.c, this.d, this.e + tx * this.a + ty * this.c, this.f + tx * this.b + ty * this.d]);
      }
      scale(sx = 1, sy = sx) {
        return new (globalThis as any).DOMMatrix([this.a * sx, this.b * sx, this.c * sy, this.d * sy, this.e, this.f]);
      }
      rotate(deg = 0) {
        const r = (deg * Math.PI) / 180;
        const cos = Math.cos(r); const sin = Math.sin(r);
        return new (globalThis as any).DOMMatrix([this.a * cos + this.c * sin, this.b * cos + this.d * sin, -this.a * sin + this.c * cos, -this.b * sin + this.d * cos, this.e, this.f]);
      }
      inverse() {
        const det = this.a * this.d - this.b * this.c;
        if (!det) return new (globalThis as any).DOMMatrix();
        return new (globalThis as any).DOMMatrix([this.d / det, -this.b / det, -this.c / det, this.a / det, (this.c * this.f - this.d * this.e) / det, (this.b * this.e - this.a * this.f) / det]);
      }
      transformPoint(p: any) { return { x: this.a * (p.x ?? 0) + this.c * (p.y ?? 0) + this.e, y: this.b * (p.x ?? 0) + this.d * (p.y ?? 0) + this.f, z: p.z ?? 0, w: p.w ?? 1 }; }
    };
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

async function extractPdf(
  buffer: Buffer,
  maxChars: number,
  maxPages: number,
  allowOcr = true
): Promise<string> {
  ensureDomMatrixPolyfill();
  let text = "";
  try {
    const { PDFParse } = await importPdfParse();
    const parser = new PDFParse({ data: buffer });
    const result = await parser.getText({ first: maxPages });
    await parser.destroy();
    text = result.text;
  } catch (err) {
    console.error("[text-extractor] pdf-parse failed, will try OCR fallback:", err);
  }

  // Image-only / scanned PDFs land here — pdf-parse returns nothing meaningful.
  // Hand off to Document AI OCR; if it's disabled or fails, we keep whatever
  // pdf-parse gave us (likely empty) and let the caller decide what to do.
  //
  // OCR sends the document bytes to a third party, so it only runs on paths
  // where the uploader consented to AI processing — see `allowOcr`.
  if (allowOcr && text.trim().length < PDF_MIN_TEXT_CHARS) {
    const ocrText = await ocrPdfWithDocumentAI(buffer, maxPages);
    if (ocrText && ocrText.trim().length > text.trim().length) {
      text = ocrText;
    }
  }

  return text.slice(0, maxChars);
}

async function extractDocx(buffer: Buffer, maxChars: number): Promise<string> {
  const result = await mammoth.extractRawText({ buffer });
  return result.value.slice(0, maxChars);
}

async function extractSpreadsheet(buffer: Buffer, maxChars: number): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return "";

  // Convert first 100 rows to CSV-like text
  const lines: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber > 100) return;
    const values = (row.values as (string | number | null)[]).slice(1); // row.values is 1-indexed
    lines.push(values.map((v) => (v != null ? String(v) : "")).join(", "));
  });
  return lines.join("\n").slice(0, maxChars);
}
