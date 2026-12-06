import { PDFDocument } from "pdf-lib";

/**
 * Return a smaller PDF containing only the first `maxPages` pages.
 * Used to cap the bytes shipped to the AI provider when generating a short
 * filename + description — for that task only the first few pages matter,
 * and trimming a 100-page packet to 3 pages is a large latency win.
 *
 * Returns the original buffer untouched if the PDF has <= maxPages pages or
 * if loading fails (so callers can use the result unconditionally).
 */
export async function trimPdfForAi(
  pdfBuffer: Buffer,
  maxPages = 3
): Promise<Buffer> {
  try {
    const src = await PDFDocument.load(pdfBuffer);
    if (src.getPageCount() <= maxPages) return pdfBuffer;

    const dst = await PDFDocument.create();
    const indices = Array.from({ length: maxPages }, (_, i) => i);
    const copied = await dst.copyPages(src, indices);
    for (const page of copied) dst.addPage(page);
    const saved = await dst.save();
    return Buffer.from(saved);
  } catch {
    return pdfBuffer;
  }
}
