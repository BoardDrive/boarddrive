import { describe, expect, it } from "vitest";
import { PDFDocument, PDFPage, degrees } from "pdf-lib";
import { ensureDomMatrixPolyfill } from "@/ee/ai/text-extractor";
import { createTaggedPublicAgenda } from "@/lib/pdf/agenda-pdf-tagged";
import { FOOTER_BASELINE_Y } from "@/lib/pdf/agenda-pdf";
import { renderQualityReviewPdf } from "@/lib/pdf/quality-review-pdf";
import type { MeetingInfo, TocSection } from "@/lib/pdf/toc-generator";
import { createBasicBoardAgenda, createBoardAgendaChunk } from "./agenda-pdf-board";
import { buildFinalizedMinutesPdf } from "./finalized-minutes-pdf";
import { createMotionTrackingSheet } from "./motion-tracker";
import { generateSummaryPdf } from "./summary-generator";
import { ATTACHMENT_STRIP, stampPacketPageNumbers } from "./packet-page-numbers";

/**
 * Every generated PDF numbers its pages "Page N of M". Asserted on the drawn
 * output (via pdfjs) rather than the source: what matters is that the label
 * reaches every page, with the right total, in the footer.
 */

type Run = { text: string; x: number; y: number };

async function pagesText(bytes: Uint8Array): Promise<Run[][]> {
  ensureDomMatrixPolyfill();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const out: Run[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const runs: Run[] = [];
    for (const it of content.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      runs.push({ text: it.str, x: it.transform[4], y: it.transform[5] });
    }
    out.push(runs);
  }
  return out;
}

function pageLabels(pages: Run[][]): (Run | undefined)[] {
  return pages.map((runs) => runs.find((r) => /^Page \d+ of \d+$/.test(r.text)));
}

function expectNumbered(pages: Run[][]) {
  const labels = pageLabels(pages);
  expect(labels.map((l) => l?.text)).toEqual(
    pages.map((_, i) => `Page ${i + 1} of ${pages.length}`),
  );
  return labels as Run[];
}

const meeting: MeetingInfo = {
  title: "Regular Board Meeting",
  type: "Regular",
  date: "2026-10-13",
  time: "6:00 PM",
  location: "Board Room",
  districtName: "Example CUSD 1",
};

// Enough items to spill over onto a second page in every agenda renderer.
const sections: TocSection[] = Array.from({ length: 4 }, (_, s) => ({
  title: `${s + 1}. Section ${s + 1}`,
  isPrivate: false,
  items: Array.from({ length: 14 }, (_, i) => ({
    title: `${String.fromCharCode(65 + i)}. Item ${i + 1} of section ${s + 1}`,
    status: "PUBLISHED",
    attachmentCount: 0,
    description: "<p>Some description text for the item.</p>",
  })),
}));

describe("page numbers", () => {
  it("public agenda (tagged)", async () => {
    const pages = await pagesText(await createTaggedPublicAgenda(sections, meeting));
    expect(pages.length).toBeGreaterThan(1);
    expectNumbered(pages);
  }, 30_000);

  it("board agenda, in line with the footer", async () => {
    const pages = await pagesText(await createBasicBoardAgenda(sections, meeting));
    expect(pages.length).toBeGreaterThan(1);
    const labels = expectNumbered(pages);
    for (const [i, label] of labels.entries()) {
      const title = pages[i].find((r) => r.text === meeting.title && r.y < 60);
      expect(title?.y).toBeCloseTo(label.y, 0);
      // The packet stamps its own count at this baseline.
      expect(label.y).toBeCloseTo(FOOTER_BASELINE_Y, 0);
    }
  }, 30_000);

  // Two agendas on the same date must not print identically: the meeting's own
  // title is on every page of each, so a loose page names its meeting.
  it("meeting title on every page of each agenda", async () => {
    const docs = [
      await createTaggedPublicAgenda(sections, meeting),
      await createBasicBoardAgenda(sections, meeting),
      await createBoardAgendaChunk(sections, meeting, { showHeader: false }),
    ];
    for (const pdf of docs) {
      const pages = await pagesText(pdf);
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) {
        expect(page.some((r) => r.text === meeting.title)).toBe(true);
      }
    }
  }, 30_000);

  it("board agenda for the packet carries no count of its own", async () => {
    const whole = await pagesText(await createBasicBoardAgenda(sections, meeting, undefined, { pageNumbers: false }));
    const chunk = await pagesText(await createBoardAgendaChunk(sections, meeting, { showHeader: true }));
    expect(pageLabels(whole).every((l) => !l)).toBe(true);
    expect(pageLabels(chunk).every((l) => !l)).toBe(true);
  }, 30_000);

  it("summary", async () => {
    const pdf = await generateSummaryPdf({
      meetingTitle: meeting.title,
      meetingDate: meeting.date,
      meetingType: "REGULAR",
      districtName: meeting.districtName,
      sections: sections.map((s) => ({
        title: s.title,
        isPrivate: false,
        items: s.items.map((it) => ({ letter: "A.", title: it.title, summary: "<p>A summary.</p>" })),
      })),
    });
    expectNumbered(await pagesText(pdf));
  }, 30_000);

  it("quality review", async () => {
    const pdf = await renderQualityReviewPdf({
      meeting,
      generatedAt: "2026-10-13T12:00:00Z",
      model: null,
      summary: "Looks fine.",
      findings: [],
    });
    expectNumbered(await pagesText(new Uint8Array(pdf)));
  }, 30_000);

  it("finalized minutes", async () => {
    const pdf = await buildFinalizedMinutesPdf({
      letterhead: {
        title: "Regular Board Meeting Minutes",
        districtName: "Example CUSD 1",
        dateLine: "Tuesday, October 13, 2026",
        timeLine: "6:00 PM",
        locationLine: "Board Room",
      },
      html: "<p>Minutes.</p>".repeat(80),
    });
    const pages = await pagesText(new Uint8Array(pdf));
    expect(pages.length).toBeGreaterThan(1);
    expectNumbered(pages);
  }, 30_000);

  it("motion tracking sheet", async () => {
    const pdf = await createMotionTrackingSheet(
      {
        id: "m",
        title: meeting.title,
        date: meeting.date,
        sections: sections.map((s, si) => ({
          id: `s${si}`,
          title: s.title,
          items: s.items.slice(0, 4).map((it, ii) => ({
            id: `s${si}i${ii}`,
            title: it.title,
            recommendedAction: "I move to approve.",
            recommendedActionType: "MOTION" as const,
          })),
        })),
      },
      [{ id: "u1", name: "Pat Lee" }, { id: "u2", name: "Sam Ortiz" }],
      null,
    );
    const pages = await pagesText(pdf);
    expect(pages.length).toBeGreaterThan(1);
    expectNumbered(pages);
  }, 30_000);
});

describe("stampPacketPageNumbers", () => {
  it("numbers agenda pages in the footer and attachment pages in a strip below the file", async () => {
    const doc = await PDFDocument.create();
    const agenda = doc.addPage([612, 792]);
    const upright = doc.addPage([612, 792]);
    const turned = doc.addPage([612, 792]);
    turned.setRotation(degrees(90));

    await stampPacketPageNumbers(doc, new Set<PDFPage>([agenda]));

    expect(agenda.getSize()).toEqual({ width: 612, height: 792 });
    // The attachment's own content keeps its coordinates; the strip is new
    // area on the side that displays as the bottom.
    expect(upright.getMediaBox()).toEqual({ x: 0, y: -ATTACHMENT_STRIP, width: 612, height: 792 + ATTACHMENT_STRIP });
    expect(turned.getMediaBox()).toEqual({ x: 0, y: 0, width: 612 + ATTACHMENT_STRIP, height: 792 });

    const pages = await pagesText(await doc.save());
    const [a, u, t] = expectNumbered(pages);
    expect(a.y).toBeCloseTo(FOOTER_BASELINE_Y, 0);
    expect(u.y).toBeLessThan(0);
    // pdfjs reports positions in the page's unrotated space: on a page turned
    // 90° clockwise the visual bottom is the right edge.
    expect(t.x).toBeGreaterThan(612);
  });
});
