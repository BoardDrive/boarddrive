/**
 * Whole-document text extraction with page markers, for policy indexing.
 *
 * Distinct from src/ee/ai/text-extractor.ts, which deliberately caps output at
 * a few thousand characters and two pages because it feeds file labelling and
 * summaries. Indexing a policy manual needs the opposite: every page, and the
 * page number each passage sits on, so a citation can open the viewer at the
 * right spot.
 *
 * Output is a single string with `--- PAGE N ---` markers between pages. The
 * policy slicer maps a character offset back to a page number by scanning for
 * the nearest preceding marker (see pageForOffset).
 */
import { ensureDomMatrixPolyfill, importPdfParse } from "@/ee/ai/text-extractor";
import { ocrPdfWithDocumentAI } from "@/ee/ai/ocr";

/** Below this much text on a page, a PDF is treated as image-only. */
const MIN_TEXT_CHARS = 50;

/** Guard against a runaway manual eating the whole function budget. */
const MAX_PAGES = 2_000;

export const PAGE_MARKER_RE = /--- PAGE (\d+) ---/g;

export interface ExtractedPages {
  /** Full text with `--- PAGE N ---` markers between pages. */
  text: string;
  totalPages: number;
  /** True when the text came from OCR rather than an embedded text layer. */
  ocr: boolean;
}

/**
 * Fix the artifacts PDF text extraction reliably introduces: ligatures, odd
 * unicode spaces, and words hyphenated across a line break. Runs per page,
 * before the marker is prepended, so markers stay intact.
 */
export function cleanExtractedText(text: string): string {
  return text
    .replace(/ﬀ/g, "ff")
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/ﬃ/g, "ffi")
    .replace(/ﬄ/g, "ffl")
    .replace(/[   ]/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    // Word split across a line break: "grie-\nvance" → "grievance".
    .replace(/(\w)-\n(\w)/g, "$1$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Extract every page of a PDF, marker-separated. Falls back to OCR when scanned. */
export async function extractPdfPages(buffer: Buffer): Promise<ExtractedPages> {
  ensureDomMatrixPolyfill();

  let pages: { num: number; text: string }[] = [];
  let totalPages = 0;

  try {
    const { PDFParse } = await importPdfParse();
    const parser = new PDFParse({ data: buffer });
    const result = await parser.getText({ first: MAX_PAGES });
    await parser.destroy();
    pages = result.pages ?? [];
    totalPages = result.total ?? pages.length;
  } catch (err) {
    console.error("[policies/pdf-pages] pdf-parse failed, will try OCR fallback:", err);
  }

  const embedded = joinPages(pages);

  // Image-only / scanned manual — pdf-parse returns nothing meaningful. Document
  // AI OCR has no per-page structure we can trust, so the whole OCR result is
  // treated as page 1: retrieval still works, citations just can't deep-link.
  if (embedded.replace(/\s/g, "").length < MIN_TEXT_CHARS) {
    const ocrText = await ocrPdfWithDocumentAI(buffer, MAX_PAGES);
    if (ocrText && ocrText.trim().length > embedded.trim().length) {
      const cleaned = cleanExtractedText(ocrText);
      return {
        text: `--- PAGE 1 ---\n${cleaned}`,
        totalPages: totalPages || 1,
        ocr: true,
      };
    }
  }

  return { text: embedded, totalPages: totalPages || pages.length, ocr: false };
}

/**
 * Every page's text-layer text, cleaned, with no OCR fallback. For callers that
 * cannot wait on Document AI — a phone call searching an attachment mid-
 * conversation — and would rather say "that one is a scan" than hold the line.
 * Pages with no text come back with empty text so numbering stays true.
 */
export async function extractPdfPageTexts(
  buffer: Buffer,
  maxPages: number
): Promise<{ pages: { num: number; text: string }[]; totalPages: number }> {
  ensureDomMatrixPolyfill();
  const { PDFParse } = await importPdfParse();
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText({ first: Math.min(maxPages, MAX_PAGES) });
    const pages = (result.pages ?? []).map((p) => ({
      num: p.num,
      text: cleanExtractedText(p.text ?? ""),
    }));
    return { pages, totalPages: result.total ?? pages.length };
  } finally {
    await parser.destroy();
  }
}

function joinPages(pages: { num: number; text: string }[]): string {
  const parts: string[] = [];
  for (const page of pages) {
    const cleaned = cleanExtractedText(page.text ?? "");
    if (cleaned) parts.push(`--- PAGE ${page.num} ---\n${cleaned}`);
  }
  return parts.join("\n\n");
}

/**
 * 1-based page number for a character offset into marker-bearing text: the
 * page whose marker most recently preceded that offset. Returns 1 when the
 * offset sits before any marker.
 */
export function pageForOffset(text: string, offset: number): number {
  const re = new RegExp(PAGE_MARKER_RE.source, "g");
  let page = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > offset) break;
    page = Number(m[1]) || page;
  }
  return page;
}

/** Strip `--- PAGE N ---` markers from text destined for the model or a chunk. */
export function stripPageMarkers(text: string): string {
  return text.replace(new RegExp(PAGE_MARKER_RE.source, "g"), "").replace(/\n{3,}/g, "\n\n");
}
