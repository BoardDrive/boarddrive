// Tagged (Section 508 / PDF-UA) renderer for the public agenda.
//
// @react-pdf/renderer cannot emit a structure tree, so a screen reader gets an
// untagged document with no headings, list semantics, or reading order. This
// renderer produces the same visual layout with pdfkit's structure API
// (doc.struct), yielding a real StructTreeRoot:
//
//   Document → Sect → { H2 (section title), L → LI → { Lbl (letter), LBody (title) } }
//
// The public agenda is the clean case: it renders only section titles and item
// letters/titles — no rich-text descriptions or tables — so the mapping from
// data to tags is exact. Decorative header/footer are marked as Artifacts so
// they stay out of the reading order. Pure JS, no headless browser.
//
// Layout constants mirror the react-pdf renderer in agenda-pdf.tsx so output is
// visually comparable. This module is intentionally self-contained (no
// react-pdf import) and is loaded lazily by createBasicPublicAgenda with a
// fallback to the legacy renderer.
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import type { TocSection, MeetingInfo } from "./toc-generator";

const FONT_DIR = path.join(process.cwd(), "public", "fonts", "inter");

// The font files, read from disk once per instance rather than once per PDF.
const fontBytes = new Map<string, Buffer>();
function interFont(file: string): Buffer {
  let bytes = fontBytes.get(file);
  if (!bytes) {
    bytes = fs.readFileSync(path.join(FONT_DIR, file));
    fontBytes.set(file, bytes);
  }
  return bytes;
}

// Geometry (mirrors PAGE / MARGIN / SIZE / indents in agenda-pdf.tsx)
const PAGE = { w: 612, h: 792 };
const MARGIN = { left: 46, right: 46, top: 50, bottom: 60 };
const SIZE = { body: 12, head: 19, sub: 15, foot: 8 };
const ITEM_INDENT = 28; // left indent of the letter prefix
const LETTER_W = 18; // reserved width for "A."
const BODY_X_OFFSET = ITEM_INDENT + LETTER_W; // item body starts 46pt from the left margin
const CONTENT_W = PAGE.w - MARGIN.left - MARGIN.right; // 520

// Palette (mirrors agendaColors in agenda-pdf.tsx)
const COLOR = {
  navy: "#0F1729",
  dark: "#262626",
  gray: "#595959",
  lightGray: "#A6A6A6",
  divGray: "#D1D1D1",
};

// Mirror of the private helper in agenda-pdf.tsx.
function formatLongDate(dateStr: string): string {
  try {
    return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

// Mirror of splitItemTitle in agenda-pdf.tsx: "A. Item title" → letter + body.
function splitItemTitle(title: string): { letter: string; body: string } {
  const m = title.match(/^([A-Z]\.|[A-Z]\.\d+\.|\d+(?:\.\d+)?\.)\s+([\s\S]*)/);
  if (m) return { letter: m[1], body: m[2] };
  return { letter: "", body: title };
}

// Shorten `text` with an ellipsis until it fits `maxW` at the current font.
function fitText(doc: PDFKit.PDFDocument, text: string, maxW: number): string {
  if (doc.widthOfString(text) <= maxW) return text;
  let t = text;
  while (t.length > 1 && doc.widthOfString(`${t}…`) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

// Draw the header (logo, label, title, district, date/time/location, rules).
// The meeting's title leads (mirror of agendaHeading in agenda-pdf.tsx), so two
// agendas dated the same day can't be mistaken for each other; "Meeting Notice
// & Agenda" drops to a label above it, tagged P. The title is tagged H1 — the
// document's sole top-level heading, so the section H2s below it don't skip a
// level — everything else is decorative and stays out of the reading order as
// an Artifact. A meeting with no title keeps the old fixed heading.
function drawHeader(
  doc: PDFKit.PDFDocument,
  root: PDFKit.PDFStructureElement,
  meeting: MeetingInfo,
  logoBytes?: Uint8Array,
) {
  const left = MARGIN.left;
  const top = MARGIN.top;
  let textX = left;

  doc.markContent("Artifact");
  if (logoBytes) {
    doc.image(Buffer.from(logoBytes), left, top, { fit: [48, 48] });
    textX = left + 48 + 12;
  }
  doc.endMarkedContent();

  const textW = PAGE.w - MARGIN.right - textX;
  const meetingTitle = meeting.title?.trim();

  if (meetingTitle) {
    root.add(
      doc.struct("P", {}, () => {
        doc
          .font("Inter-Bold")
          .fontSize(10)
          .fillColor(COLOR.gray)
          .text("MEETING NOTICE & AGENDA", textX, top, { width: textW, characterSpacing: 0.6 });
      }),
    );
  }

  root.add(
    doc.struct("H1", {}, () => {
      doc
        .font("Inter-Bold")
        .fontSize(SIZE.head)
        .fillColor(COLOR.navy)
        .text(
          meetingTitle || "Board of Education Meeting Notice & Agenda",
          textX,
          meetingTitle ? doc.y + 2 : top,
          { width: textW },
        );
    }),
  );

  doc.markContent("Artifact");
  doc
    .font("Inter-Bold")
    .fontSize(SIZE.sub)
    .fillColor(COLOR.navy)
    .text(meeting.districtName || "School District", textX, doc.y + 4, { width: textW });

  // Dark rule below the taller of logo / text block.
  let y = Math.max(doc.y, top + 48) + 8;
  doc.moveTo(left, y).lineTo(PAGE.w - MARGIN.right, y).lineWidth(1).strokeColor(COLOR.dark).stroke();
  y += 10;

  doc
    .font("Inter-Bold")
    .fontSize(SIZE.body)
    .fillColor(COLOR.dark)
    .text(formatLongDate(meeting.date), left, y, { width: CONTENT_W });
  if (meeting.time) {
    doc.font("Inter").fontSize(SIZE.body).fillColor(COLOR.dark).text(meeting.time, left, doc.y + 2, { width: CONTENT_W });
  }
  if (meeting.location) {
    doc.font("Inter").fontSize(SIZE.body).fillColor(COLOR.dark).text(meeting.location, left, doc.y + 2, { width: CONTENT_W });
  }

  const softY = doc.y + 4;
  doc.moveTo(left, softY).lineTo(PAGE.w - MARGIN.right, softY).lineWidth(0.5).strokeColor(COLOR.divGray).stroke();

  doc.endMarkedContent();

  // Position the cursor for the tagged body content.
  doc.x = left;
  doc.y = softY + 14;
}

// Draw the repeating footer (meeting title, page count, date) on every page as
// an Artifact. The title, not the district, so a page separated from the rest
// still names its meeting; it is cut to one line short of the page count.
function drawFooters(doc: PDFKit.PDFDocument, meeting: MeetingInfo) {
  const range = doc.bufferedPageRange();
  const dateStr = formatLongDate(meeting.date);
  const left = meeting.title?.trim() || meeting.districtName || "School District";

  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.markContent("Artifact");

    const ruleY = PAGE.h - 48;
    doc.moveTo(MARGIN.left, ruleY).lineTo(PAGE.w - MARGIN.right, ruleY).lineWidth(0.5).strokeColor(COLOR.divGray).stroke();

    const textY = PAGE.h - 42;
    doc.font("Inter").fontSize(SIZE.foot).fillColor(COLOR.lightGray);
    doc.text(fitText(doc, left, CONTENT_W / 3 - 8), MARGIN.left, textY, { lineBreak: false });
    const dw = doc.widthOfString(dateStr);
    doc.text(dateStr, PAGE.w - MARGIN.right - dw, textY, { lineBreak: false });
    const pageLabel = `Page ${i + 1} of ${range.count}`;
    const pw = doc.widthOfString(pageLabel);
    doc.text(pageLabel, (PAGE.w - pw) / 2, textY, { lineBreak: false });

    doc.endMarkedContent();
  }
}

export async function createTaggedPublicAgenda(
  sections: TocSection[],
  meeting: MeetingInfo,
  logoBytes?: Uint8Array,
): Promise<Uint8Array> {
  const docTitle = meeting.title ? `${meeting.title} — Agenda` : "Meeting Agenda";

  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: MARGIN.top, bottom: MARGIN.bottom, left: MARGIN.left, right: MARGIN.right },
    pdfVersion: "1.7",
    tagged: true, // emit the structure tree / MarkInfo
    // NB: we intentionally do NOT pass `subset: "PDF/UA"`. That option makes
    // pdfkit emit a CIDSet built only from *referenced* glyph widths, but the
    // embedded subset font program contains more CIDs (.notdef, composite
    // parts), so veraPDF fails ISO 14289-1:2014 7.21.4.2 (CIDSet must list
    // every CID in the font program). A CIDSet isn't required for PDF/UA, so
    // instead of emitting an incomplete one we skip it and declare
    // conformance by appending the pdfuaid metadata manually before end()
    // (see below) — same marker, no CIDSet.
    displayTitle: true, // show the document title (not filename) in the viewer
    lang: "en-US",
    bufferPages: true, // needed to stamp the footer on every page at the end
    autoFirstPage: true,
    info: {
      Title: docTitle,
      Author: meeting.districtName || "School District",
    },
  });

  doc.registerFont("Inter", interFont("Inter-Regular.ttf"));
  doc.registerFont("Inter-Bold", interFont("Inter-Bold.ttf"));
  doc.registerFont("Inter-Italic", interFont("Inter-Italic.ttf"));

  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const root = doc.struct("Document");
  doc.addStructure(root); // attach so child content closures render in reading order

  // Header (page 1 only): title is tagged H1, the rest stays decorative.
  drawHeader(doc, root, meeting, logoBytes);

  // Public version: private sections show a title only (no items).
  const publicSections = sections.map((s) => (s.isPrivate ? { ...s, items: [] } : s));

  for (const section of publicSections) {
    const sect = doc.struct("Sect");
    root.add(sect);

    sect.add(
      doc.struct("H2", {}, () => {
        doc
          .font("Inter-Bold")
          .fontSize(SIZE.body)
          .fillColor(COLOR.dark)
          .text(section.title, MARGIN.left, doc.y, { width: CONTENT_W });
      }),
    );
    // Added after the H2 draws (not before): pdfkit can auto-paginate mid
    // `.text()` call on overflow, so adding the bookmark first risks pinning
    // it to the previous page if this title is what triggers the break.
    doc.outline.addItem(section.title);

    if (section.items.length > 0) {
      const list = doc.struct("L");
      sect.add(list);

      for (const item of section.items) {
        const { letter, body } = splitItemTitle(item.title);
        const li = doc.struct("LI");
        list.add(li);

        // Label + body share one absolute rowY across two doc.text() calls;
        // break the page ourselves first so a stale rowY can't make each
        // call auto-paginate independently (label stranded alone on one
        // page, body pushed to the next).
        doc.font("Inter").fontSize(SIZE.body);
        const lineHeight = doc.currentLineHeight(true);
        if (doc.y + 4 + lineHeight > PAGE.h - MARGIN.bottom) {
          doc.addPage();
        }
        const rowY = doc.y + 4;
        if (letter) {
          li.add(
            doc.struct("Lbl", {}, () => {
              doc
                .font("Inter")
                .fontSize(SIZE.body)
                .fillColor(COLOR.dark)
                .text(letter, MARGIN.left + ITEM_INDENT, rowY, { width: LETTER_W, lineBreak: false });
            }),
          );
        }
        li.add(
          doc.struct("LBody", {}, () => {
            doc
              .font("Inter")
              .fontSize(SIZE.body)
              .fillColor(COLOR.dark)
              .text(body || item.title, MARGIN.left + BODY_X_OFFSET, rowY, {
                width: CONTENT_W - BODY_X_OFFSET,
              });
          }),
        );
      }
    }

    doc.y += 8; // gap between sections
  }

  root.end();

  drawFooters(doc, meeting);

  // Declare PDF/UA-1 conformance by hand: append the pdfuaid identifier to the
  // XMP metadata stream (which pdfkit always writes for pdfVersion !== 1.3).
  // This is the same marker `subset: "PDF/UA"` would add via endSubset(), but
  // without also triggering pdfkit's incomplete-CIDSet emission. `appendXML`
  // is a runtime method on the document not covered by @types/pdfkit.
  (doc as unknown as { appendXML: (xml: string, newline?: boolean) => void }).appendXML(`
        <rdf:Description xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" rdf:about="">
            <pdfuaid:part>1</pdfuaid:part>
        </rdf:Description>
        `);

  doc.end();
  const buf = await done;
  return new Uint8Array(buf);
}
