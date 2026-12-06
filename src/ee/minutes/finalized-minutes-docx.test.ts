import { describe, expect, it } from "vitest";
import { buildFinalizedMinutesDocx, buildMinutesModeDocx } from "./minutes-mode-docx";

/**
 * The finalized editor offers sizes, underline and alignment because its .docx
 * keeps them (the walker's rich mode). Asserted on the rendered file, along
 * with the converse — the draft export still flattens them — and the rules
 * both share: 11pt body, 1.15 lines, nothing above or below a paragraph.
 */
async function documentXml(buf: Buffer): Promise<string> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  return zip.file("word/document.xml")!.async("string");
}

const HTML =
  '<h2>1. Opening</h2><p style="text-align: center">Centered line</p><p><u>Underlined</u> text</p>';

const letterhead = {
  title: "Regular Board Meeting Minutes",
  districtName: "Example CUSD 1",
  dateLine: "Monday, September 14, 2026",
  timeLine: "6:00 PM",
  locationLine: "Board Room",
};

describe("buildFinalizedMinutesDocx", () => {
  it("keeps the header lines, alignment, underline and a picked size", async () => {
    const xml = await documentXml(await buildFinalizedMinutesDocx({ letterhead, html: HTML }));
    expect(xml).toContain("Regular Board Meeting Minutes");
    expect(xml).toContain("6:00 PM");
    expect(xml).toContain("Board Room");
    // <h2> is how the editor stores 15pt (BLOCK_POINT_SIZES): 30 half-points, bold.
    const heading = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("1. Opening")), xml.indexOf("1. Opening"));
    expect(heading).toContain('<w:sz w:val="30"/>');
    expect(heading).toContain("<w:b/>");
    expect(xml).toContain('<w:jc w:val="center"/>');
    expect(xml).toContain("<w:u ");
  });

  it("gives every paragraph the same spacing, and a typed blank line is one line tall", async () => {
    const xml = await documentXml(
      await buildFinalizedMinutesDocx({
        letterhead,
        html: "<p>Motion line</p><p><br></p><p></p><p><strong>AYES: </strong>All.</p>",
      })
    );
    // From the first content paragraph: the letterhead above it is
    // single-spaced too, so a fixed look-behind window counted its lines.
    const body = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("Motion line")));
    // Four paragraphs: the motion line, two typed blank lines (kept, since the
    // editor offers them), and AYES — all at 1.15 lines with no gap around them.
    expect(body.match(/<w:spacing w:after="0" w:before="0" w:line="276"\/>/g)).toHaveLength(4);
    // A blank line is a paragraph of its own, never a line break inside one
    // (Word draws that two lines tall).
    expect(xml).not.toContain("<w:br/>");
  });

  it("leaves the draft export flat: the same HTML as notes gets none of it", async () => {
    const xml = await documentXml(
      await buildMinutesModeDocx({
        districtName: "Example CUSD 1",
        meetingTitle: "Regular Board Meeting",
        meetingDate: "2026-09-14",
        memberNames: {},
        sections: [
          {
            title: "1. Opening",
            notesHtml: HTML,
            descriptionHtml: "",
            motionText: "",
            recommendedAction: "",
            motionByUserId: null,
            secondedByUserId: null,
            votes: {},
            motionResult: null,
            votedAt: null,
            items: [],
          },
        ],
      })
    );
    expect(xml).not.toContain('<w:jc w:val="center"/>');
    expect(xml).not.toContain("<w:u ");
  });
});

describe("letterhead size", () => {
  /** The size of the run holding `text`, in half-points. */
  function sizeOf(xml: string, text: string): string | undefined {
    const at = xml.indexOf(text);
    const run = xml.slice(xml.lastIndexOf("<w:r>", at), at);
    return run.match(/<w:sz w:val="(\d+)"\/>/)?.[1];
  }

  it("prints the title and district at 15pt by default, and at the district's choice", async () => {
    const byDefault = await documentXml(await buildFinalizedMinutesDocx({ letterhead, html: "<p>Body</p>" }));
    expect(sizeOf(byDefault, "Regular Board Meeting Minutes")).toBe("30");
    expect(sizeOf(byDefault, "Example CUSD 1")).toBe("30");
    expect(sizeOf(byDefault, "Body")).toBe("22");

    const chosen = await documentXml(await buildFinalizedMinutesDocx({ letterhead, html: "<p>Body</p>", headerSize: 17 }));
    expect(sizeOf(chosen, "Regular Board Meeting Minutes")).toBe("34");
    expect(sizeOf(chosen, "Example CUSD 1")).toBe("34");
  });

  it("prints every word black, letterhead included", async () => {
    const zip = await (await import("jszip")).default.loadAsync(
      await buildFinalizedMinutesDocx({ letterhead, html: "<p>Body</p>" })
    );
    const xml = await zip.file("word/document.xml")!.async("string");
    const styles = await zip.file("word/styles.xml")!.async("string");
    // No run sets a colour of its own (the packet's navy title is gone)...
    expect(xml).not.toMatch(/<w:color w:val="(?!000000)/);
    // ...so every run takes the document default, which is black.
    expect(styles).toContain('<w:color w:val="000000"/>');
  });
});

describe("buildMinutesModeDocx spacing", () => {
  const noMotion = {
    motionText: "",
    recommendedAction: "",
    motionByUserId: null,
    secondedByUserId: null,
    votes: {},
    motionResult: null,
    votedAt: null,
  };

  /** The body's paragraphs as text, a blank line read as "". */
  function bodyLines(xml: string): string[] {
    const body = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("1. Opening")));
    return [...body.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].map((m) =>
      [...m[1].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("").trim()
    );
  }

  it("follows every block with one blank line, and colons only a title with notes after it", async () => {
    const xml = await documentXml(
      await buildMinutesModeDocx({
        districtName: "Example CUSD 1",
        meetingTitle: "Regular Board Meeting",
        meetingDate: "2026-09-14",
        memberNames: {},
        sections: [
          {
            title: "1. Opening",
            notesHtml: "",
            descriptionHtml: "",
            ...noMotion,
            items: [
              { title: "A. Pledge", notesHtml: "", descriptionHtml: "", ...noMotion },
              // The typed empty paragraph goes; the blank lines are placed, not kept.
              { title: "B. Roll Call", notesHtml: "<p>All present.</p><p></p><p>Quorum.</p>", descriptionHtml: "", ...noMotion },
            ],
          },
          {
            title: "2. Reports",
            notesHtml: "",
            descriptionHtml: "",
            ...noMotion,
            items: [{ title: "A. Finance", notesHtml: "<p>On budget.</p>", descriptionHtml: "", ...noMotion }],
          },
        ],
      })
    );
    expect(bodyLines(xml)).toEqual([
      "1. Opening",
      "",
      "A. Pledge",
      "",
      "B. Roll Call: All present.",
      "",
      "Quorum.",
      "",
      "2. Reports",
      "",
      "A. Finance: On budget.",
    ]);
    // Every body paragraph: 1.15 lines, nothing above or below.
    const body = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("1. Opening")));
    expect(body.match(/<w:spacing [^>]*\/>/g)?.every((t) => t === '<w:spacing w:after="0" w:before="0" w:line="276"/>')).toBe(true);
    expect(xml).not.toContain('<w:sz w:val="21"/>');
  });
});

describe("minutes header layouts", () => {
  const banner = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAZAAAABkCAIAAAAnqfEgAAABEklEQVR42u3UQQ0AAAjEsHOCD6ShHh2QJlWwx1I9ACdEAsCwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDEsFwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMSwXAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMC/lq6ntBB8uWuyQAAAABJRU5ErkJggg==", "base64"));

  it("centers the image above centered title lines", async () => {
    const xml = await documentXml(
      await buildFinalizedMinutesDocx({ letterhead, html: HTML, logoBytes: banner, headerLayout: "center" })
    );
    expect(xml).toContain("<w:drawing>");
    expect(xml).toContain("Regular Board Meeting Minutes");
    expect(xml).not.toContain("<w:tbl>");
  });

  it("drops the title and district text for image-only, keeping the date lines", async () => {
    const xml = await documentXml(
      await buildFinalizedMinutesDocx({ letterhead, html: HTML, logoBytes: banner, headerLayout: "image-only" })
    );
    expect(xml).toContain("<w:drawing>");
    // The district name still rides along as the image's alt text, so look at
    // printed runs, not the raw XML.
    expect(xml).not.toContain(">Regular Board Meeting Minutes<");
    expect(xml).not.toContain(">Example CUSD 1<");
    expect(xml).toContain("Monday, September 14, 2026");
  });

  it("falls back to the title text when image-only has no readable image", async () => {
    const xml = await documentXml(
      await buildFinalizedMinutesDocx({ letterhead, html: HTML, headerLayout: "image-only" })
    );
    expect(xml).toContain("Regular Board Meeting Minutes");
  });

  it("keeps the original logo-beside-title table for the default layout", async () => {
    const xml = await documentXml(await buildFinalizedMinutesDocx({ letterhead, html: HTML, logoBytes: banner }));
    expect(xml).toContain("<w:tbl>");
  });
});
