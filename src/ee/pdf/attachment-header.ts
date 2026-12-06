import {
  PDFDocument, PDFPage, PDFFont, rgb, StandardFonts, PDFName, PDFArray,
} from "pdf-lib";

// Horizontal inset of the banner rectangle from the page edges. Earlier
// versions painted the banner edge-to-edge which read as a header bleed;
// pulling it in by SIDE_INSET leaves a margin like a stamped-on sticker.
const SIDE_INSET = 28;
// Inner padding from the banner's left/right edges to the text columns.
const TEXT_PAD = 14;
// Safe-zone above the banner: most printers have a ~0.25" unprintable margin
// at the top edge. Leaving this area blank keeps the banner text entirely
// within the printable region and avoids the awkward "cut-off gray rectangle"
// that appears if the banner bg extends to the physical page edge.
const SAFE_MARGIN_TOP = 18;

// Vertical layout. The banner is sized from these so empty trailing
// whitespace under the last line goes away when the description is
// short/absent. TOP_PAD and BOTTOM_PAD measure rect-edge to baseline,
// chosen so that visible (glyph-edge to rect-edge) padding lands
// roughly symmetric — TOP_PAD - ascent ≈ BOTTOM_PAD - descent ≈ 9pt.
const BANNER_TOP_PAD = 16;
const HEADER_LINE_H = 16; // baseline-to-baseline; same for every line
const BANNER_BOTTOM_PAD = 11;

// Reserved width on the right of the banner so the page counter and
// "Link to top" link don't collide with the section/item line.
const RIGHT_RESERVE = 80;

const BANNER_BG = rgb(0.92, 0.92, 0.92);
// Private attachments get a light pink banner so reviewers can see at a
// glance that the file is sensitive even when only a single page is on
// screen.
const BANNER_BG_PRIVATE = rgb(0.99, 0.91, 0.93);
const BORDER = rgb(0.2, 0.2, 0.2);
const TEXT_PRIMARY = rgb(0.15, 0.15, 0.15);
const TEXT_MUTED = rgb(0.4, 0.4, 0.4);
const LINK_COLOR = rgb(0.13, 0.39, 0.92);

interface AttachmentMeta {
  sectionTitle: string;
  itemTitle: string;
  fileName: string;
  description?: string;
  isPrivate: boolean;
}

/**
 * Merges an attachment PDF into targetDoc, drawing a banner strip above each
 * page. Uses copyPages (which shares indirect objects across pages of the same
 * source doc) rather than per-page embedPage (which duplicates resource dicts)
 * — this avoids 3–4x size inflation on image-heavy scanned PDFs.
 *
 * Each copied page's MediaBox is extended upward by the banner height so the
 * original content is preserved at full resolution; the banner draws in the
 * new top strip without overlaying anything.
 *
 * Falls back to embedPage for rotated pages (rare — upload normalizes
 * rotation — but the fallback keeps output correct if any slip through).
 */
export async function embedAttachmentWithHeader(
  targetDoc: PDFDocument,
  attachmentBytes: Buffer,
  meta: AttachmentMeta
): Promise<void> {
  const attachDoc = await PDFDocument.load(attachmentBytes);
  const pageCount = attachDoc.getPageCount();
  if (pageCount === 0) return;

  const boldFont = await targetDoc.embedFont(StandardFonts.HelveticaBold);
  const regularFont = await targetDoc.embedFont(StandardFonts.Helvetica);

  const indices = attachDoc.getPageIndices();
  const copiedPages = await targetDoc.copyPages(attachDoc, indices);

  // Link target for "Link to top" anchors on every banner. We capture
  // the packet's existing first page (the agenda title page) before any
  // of this attachment's pages get appended, so subsequent attachments
  // still resolve to the same destination.
  const packetFirstPage =
    targetDoc.getPageCount() > 0 ? targetDoc.getPage(0) : null;

  // Pre-measure once. All pages of an attachment share the same width, so
  // wrap and one-line-fit decisions stay consistent across pages — readers
  // see the same banner shape on every page of the file.
  const firstPageW = copiedPages[0].getSize().width;
  const textWidth = firstPageW - SIDE_INSET * 2 - TEXT_PAD * 2;

  const descPrefixWidth = boldFont.widthOfTextAtSize("File description: ", 9);
  const descLines = meta.description
    ? wrapText(meta.description, regularFont, 9, textWidth - descPrefixWidth - 2, 2)
    : [];

  const sectionItemOneLineWidth =
    boldFont.widthOfTextAtSize("Section: ", 9) +
    regularFont.widthOfTextAtSize(meta.sectionTitle, 9) +
    16 + // gap between Section and Item
    boldFont.widthOfTextAtSize("Item: ", 9) +
    regularFont.widthOfTextAtSize(meta.itemTitle, 9);
  const sectionItemOneLine = sectionItemOneLineWidth <= textWidth - RIGHT_RESERVE;

  const sectionItemLines = sectionItemOneLine ? 1 : 2;
  const totalLines = sectionItemLines + 2 + descLines.length; // + File name + File availability + desc
  // (N - 1) baseline-to-baseline gaps between N lines.
  const bannerHeight =
    BANNER_TOP_PAD + (totalLines - 1) * HEADER_LINE_H + BANNER_BOTTOM_PAD;
  const extraHeight = bannerHeight + SAFE_MARGIN_TOP;

  for (let i = 0; i < copiedPages.length; i++) {
    const copied = copiedPages[i];
    const rotation = copied.getRotation().angle;

    let page: PDFPage;
    if (rotation !== 0) {
      // Rotated page — extending MediaBox upward would push the banner to the
      // visual left/right after rotation. Fall back to the scale-and-embed
      // approach (slower, bulkier, but rotation-safe).
      const embeddedPage = await targetDoc.embedPage(attachDoc.getPage(i));
      const { width, height } = embeddedPage;
      page = targetDoc.addPage([width, height + extraHeight]);
      page.drawPage(embeddedPage, { x: 0, y: 0, width, height });
    } else {
      const mb = copied.getMediaBox();
      copied.setMediaBox(mb.x, mb.y, mb.width, mb.height + extraHeight);
      // Some PDFs declare a CropBox smaller than MediaBox; extend it too so
      // viewers don't clip the banner area we just added.
      const cb = copied.getCropBox();
      copied.setCropBox(cb.x, cb.y, cb.width, cb.height + extraHeight);
      targetDoc.addPage(copied);
      page = copied;
    }

    drawBanner(
      page,
      meta,
      i + 1,
      pageCount,
      bannerHeight,
      sectionItemOneLine,
      descLines,
      // Link to the packet's first page on every banner (page 1 included).
      // packetFirstPage will be null only if this attachment is somehow the
      // very first content in the doc, in which case the link is omitted.
      packetFirstPage && page !== packetFirstPage ? packetFirstPage : null,
      boldFont,
      regularFont,
    );
  }
}

function drawBanner(
  page: PDFPage,
  meta: AttachmentMeta,
  pageNum: number,
  totalPages: number,
  bannerHeight: number,
  sectionItemOneLine: boolean,
  descLines: string[],
  linkToFirstPage: PDFPage | null,
  boldFont: PDFFont,
  regularFont: PDFFont,
) {
  const { width, height } = page.getSize();
  const bannerLeft = SIDE_INSET;
  const bannerWidth = width - SIDE_INSET * 2;
  const textLeft = bannerLeft + TEXT_PAD;
  const textWidth = bannerWidth - TEXT_PAD * 2;

  // Banner sits below the safe margin so the printer's top dead zone
  // contains blank page rather than a clipped banner rectangle.
  const bannerTop = height - SAFE_MARGIN_TOP;
  page.drawRectangle({
    x: bannerLeft,
    y: bannerTop - bannerHeight,
    width: bannerWidth,
    height: bannerHeight,
    color: meta.isPrivate ? BANNER_BG_PRIVATE : BANNER_BG,
    borderColor: BORDER,
    borderWidth: 1,
  });

  // Top right: the page's place within this file, plus a "Link to top" anchor
  // on continuation pages. "File page", because the packet stamps its own
  // packet-wide "Page N of M" at the foot of the same page.
  const pageLabel = `File page ${pageNum} of ${totalPages}`;
  const pageLabelW = regularFont.widthOfTextAtSize(pageLabel, 8);
  const pageLabelX = bannerLeft + bannerWidth - TEXT_PAD - pageLabelW;
  const pageLabelY = bannerTop - BANNER_TOP_PAD;
  page.drawText(pageLabel, {
    x: pageLabelX,
    y: pageLabelY,
    size: 8,
    font: regularFont,
    color: TEXT_MUTED,
  });

  if (linkToFirstPage) {
    const linkText = "Link to top";
    const linkSize = 8;
    const linkW = regularFont.widthOfTextAtSize(linkText, linkSize);
    const linkX = bannerLeft + bannerWidth - TEXT_PAD - linkW;
    const linkY = pageLabelY - 12;
    page.drawText(linkText, {
      x: linkX,
      y: linkY,
      size: linkSize,
      font: regularFont,
      color: LINK_COLOR,
    });
    // Hand-drawn underline since pdf-lib's drawText has no underline option.
    page.drawLine({
      start: { x: linkX, y: linkY - 1 },
      end: { x: linkX + linkW, y: linkY - 1 },
      thickness: 0.5,
      color: LINK_COLOR,
    });
    addInternalLink(
      page,
      [linkX - 2, linkY - 3, linkX + linkW + 2, linkY + linkSize + 1],
      linkToFirstPage,
    );
  }

  // Helper for prefix + value rendering on a given line. Returns the
  // total width drawn so callers can chain (Section: …  Item: …) on one
  // line. Truncates the value if a maxWidth is supplied and it would
  // overflow.
  function drawLabeled(
    x: number,
    y: number,
    prefix: string,
    value: string,
    maxWidth: number | null,
    color = TEXT_PRIMARY,
    size = 9,
  ): number {
    const prefixW = boldFont.widthOfTextAtSize(prefix, size);
    page.drawText(prefix, { x, y, size, font: boldFont, color });
    let drawnValue = value;
    if (maxWidth !== null) {
      drawnValue = truncate(value, regularFont, size, maxWidth - prefixW - 2);
    }
    page.drawText(drawnValue, {
      x: x + prefixW + 2,
      y,
      size,
      font: regularFont,
      color,
    });
    return prefixW + 2 + regularFont.widthOfTextAtSize(drawnValue, size);
  }

  let y = bannerTop - BANNER_TOP_PAD;

  if (sectionItemOneLine) {
    const sectionDrawn = drawLabeled(textLeft, y, "Section: ", meta.sectionTitle, null);
    drawLabeled(textLeft + sectionDrawn + 16, y, "Item: ", meta.itemTitle, null);
    y -= HEADER_LINE_H;
  } else {
    drawLabeled(textLeft, y, "Section: ", meta.sectionTitle, textWidth - RIGHT_RESERVE);
    y -= HEADER_LINE_H;
    drawLabeled(textLeft, y, "Item: ", meta.itemTitle, textWidth);
    y -= HEADER_LINE_H;
  }

  drawLabeled(textLeft, y, "File name: ", meta.fileName, textWidth);
  y -= HEADER_LINE_H;

  drawLabeled(
    textLeft,
    y,
    "File availability: ",
    meta.isPrivate ? "Private" : "Public",
    textWidth,
  );

  if (descLines.length > 0) {
    y -= HEADER_LINE_H;
    drawLabeled(textLeft, y, "File description: ", descLines[0], null);
    if (descLines[1]) {
      y -= HEADER_LINE_H;
      page.drawText(descLines[1], {
        x: textLeft,
        y,
        size: 9,
        font: regularFont,
        color: TEXT_PRIMARY,
      });
    }
  }
}

// Add a clickable internal-page link annotation to `srcPage` over the
// given rect, jumping to the top-left of `destPage`. PDF Dest array uses
// the /XYZ form with explicit left/top so behavior is consistent across
// readers (some don't honor null coordinates).
function addInternalLink(
  srcPage: PDFPage,
  rect: [number, number, number, number],
  destPage: PDFPage,
) {
  const ctx = srcPage.doc.context;
  const linkDict = ctx.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: rect,
    Border: [0, 0, 0],
    Dest: [destPage.ref, "XYZ", 0, destPage.getHeight(), null],
  });
  const linkRef = ctx.register(linkDict);

  const annotsKey = PDFName.of("Annots");
  const existing = srcPage.node.lookupMaybe(annotsKey, PDFArray);
  if (existing) {
    existing.push(linkRef);
  } else {
    srcPage.node.set(annotsKey, ctx.obj([linkRef]));
  }
}

function truncate(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let t = text;
  while (t.length > 0 && font.widthOfTextAtSize(t + "...", size) > maxWidth) {
    t = t.slice(0, -1);
  }
  return t + "...";
}

function wrapText(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let i = 0;
  while (i < words.length && lines.length < maxLines) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      i++;
    } else if (!current) {
      lines.push(truncate(word, font, size, maxWidth));
      current = "";
      i++;
    } else {
      lines.push(current);
      current = "";
      if (lines.length === maxLines - 1) {
        const remaining = words.slice(i).join(" ");
        lines.push(truncate(remaining, font, size, maxWidth));
        return lines;
      }
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}
