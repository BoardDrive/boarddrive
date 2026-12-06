import { PDFDocument, PDFPage, StandardFonts, degrees, rgb } from "pdf-lib";
import { FOOTER_BASELINE_Y } from "@/lib/pdf/agenda-pdf";

// Packet-wide "Page N of M", stamped after every agenda chunk and attachment
// has been merged — only then is M known, and only the merged document knows
// where each page landed.
//
// Agenda pages are rendered without a count of their own (a chunk's "Page 1
// of 2" would be wrong here) and get this one in the gap their footer leaves
// between district name and date. Attachment pages are the district's own
// files with content possibly to the edge, so each grows a blank strip along
// its visual bottom and the number goes there, never over the file.

const SIZE = 8;
const COLOR = rgb(0.35, 0.35, 0.35); // agendaColors.gray, the footer's text color
/** Height of the strip added below an attachment page. */
export const ATTACHMENT_STRIP = 24;
/** Baseline of the number inside that strip, from the page's visual bottom. */
const STRIP_BASELINE = 9;

type Box = { x: number; y: number; width: number; height: number };

/**
 * Grow `box` by `by` points on the side that displays as the bottom once the
 * page's /Rotate (clockwise, a multiple of 90) is applied.
 */
export function extendVisualBottom(box: Box, rotation: number, by: number): Box {
  switch (rotation) {
    case 90: // visual bottom = right edge
      return { ...box, width: box.width + by };
    case 180: // visual bottom = top edge
      return { ...box, height: box.height + by };
    case 270: // visual bottom = left edge
      return { ...box, x: box.x - by, width: box.width + by };
    default:
      return { ...box, y: box.y - by, height: box.height + by };
  }
}

/**
 * Where to start a line of text `textWidth` wide so that it reads left to right
 * on screen, centred along the visual bottom of `box`, its baseline `inset`
 * points above that edge — plus the text rotation (counter-clockwise, as
 * pdf-lib takes it) that cancels the page's.
 */
export function bottomCenterOrigin(
  box: Box,
  rotation: number,
  textWidth: number,
  inset: number,
): { x: number; y: number; rotate: number } {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (rotation) {
    case 90:
      return { x: box.x + box.width - inset, y: cy - textWidth / 2, rotate: 90 };
    case 180:
      return { x: cx + textWidth / 2, y: box.y + box.height - inset, rotate: 180 };
    case 270:
      return { x: box.x + inset, y: cy + textWidth / 2, rotate: 270 };
    default:
      return { x: cx - textWidth / 2, y: box.y + inset, rotate: 0 };
  }
}

function normalizedRotation(page: PDFPage): number {
  return ((page.getRotation().angle % 360) + 360) % 360;
}

export async function stampPacketPageNumbers(
  doc: PDFDocument,
  agendaPages: ReadonlySet<PDFPage>,
): Promise<void> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const total = pages.length;

  pages.forEach((page, i) => {
    const label = `Page ${i + 1} of ${total}`;
    const textWidth = font.widthOfTextAtSize(label, SIZE);
    const rotation = normalizedRotation(page);

    let box: Box;
    let inset: number;
    if (agendaPages.has(page)) {
      box = page.getCropBox();
      inset = FOOTER_BASELINE_Y;
    } else {
      // Media and crop boxes both grow, or a viewer clips the new strip. The
      // strip is painted white: a crop box smaller than the media box can hide
      // content that growing it would otherwise bring back into view.
      // Both read before either is set: with no CropBox of its own, a page
      // reports its MediaBox as one, and would be extended twice.
      const media = extendVisualBottom(page.getMediaBox(), rotation, ATTACHMENT_STRIP);
      const crop = extendVisualBottom(page.getCropBox(), rotation, ATTACHMENT_STRIP);
      page.setMediaBox(...boxArgs(media));
      page.setCropBox(...boxArgs(crop));
      const strip = stripRect(crop, rotation, ATTACHMENT_STRIP);
      page.drawRectangle({ ...strip, color: rgb(1, 1, 1) });
      box = crop;
      inset = STRIP_BASELINE;
    }

    const o = bottomCenterOrigin(box, rotation, textWidth, inset);
    page.drawText(label, {
      x: o.x,
      y: o.y,
      size: SIZE,
      font,
      color: COLOR,
      rotate: degrees(o.rotate),
    });
  });
}

function boxArgs(b: Box): [number, number, number, number] {
  return [b.x, b.y, b.width, b.height];
}

/** The `by`-deep band along the visual bottom of `box`. */
function stripRect(box: Box, rotation: number, by: number): Box {
  switch (rotation) {
    case 90:
      return { x: box.x + box.width - by, y: box.y, width: by, height: box.height };
    case 180:
      return { x: box.x, y: box.y + box.height - by, width: box.width, height: by };
    case 270:
      return { x: box.x, y: box.y, width: by, height: box.height };
    default:
      return { x: box.x, y: box.y, width: box.width, height: by };
  }
}
