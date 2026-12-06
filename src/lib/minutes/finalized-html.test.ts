import { describe, it, expect } from "vitest";
import { buildFinalizedMinutesHtml, finalizedHtmlToText, stripEmptyBlocks } from "./finalized-html";
import type { MinutesDocxArgs } from "./docx-args";

/**
 * Finalize hands the secretary one document built from the draft. It says
 * what the Word download would have said, at one text size (section titles
 * are bold paragraphs), with a blank line — an empty paragraph — after every
 * block and none at the end.
 */

type Section = MinutesDocxArgs["sections"][number];
type Item = Section["items"][number];

const noMotion = {
  motionText: "",
  recommendedAction: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
  votedAt: null,
};

function item(title: string, notesHtml = "", extra: Partial<Item> = {}): Item {
  return { title, notesHtml, descriptionHtml: "", ...noMotion, ...extra };
}

function section(title: string, items: Item[], extra: Partial<Section> = {}): Section {
  return { title, items, notesHtml: "", descriptionHtml: "", ...noMotion, ...extra };
}

function args(sections: Section[], style: "outline" | "narrative" = "outline"): MinutesDocxArgs {
  return {
    districtName: "Lakeview SD",
    meetingTitle: "Regular Board Meeting",
    meetingDate: "2026-09-08",
    headerDateLabel: "Tuesday, September 8, 2026",
    headerLocation: "",
    sections,
    memberNames: { u1: "Ruth Delgado", u2: "Marcus Chen" },
    timeZone: "America/Chicago",
    style,
    motionStyle: "lines",
    letterhead: {
      title: "Regular Board Meeting Minutes",
      districtName: "Lakeview SD",
      dateLine: "Tuesday, September 8, 2026",
      timeLine: "6:00 PM",
      locationLine: "",
    },
  };
}

describe("buildFinalizedMinutesHtml", () => {
  it("bolds each section title, runs the item title into its first paragraph, and spaces blocks with blank lines", () => {
    const html = buildFinalizedMinutesHtml(
      args([section("1. Opening", [item("A. Roll Call", "<p>All present.</p><p>Quorum.</p>")])])
    );
    expect(html).toBe(
      "<p><strong>1. Opening</strong></p><p></p>" +
        "<p><strong>A. Roll Call:</strong> All present.</p><p></p><p>Quorum.</p>"
    );
  });

  it("gives a title its own paragraph when the notes open on a list, kept with the list", () => {
    const html = buildFinalizedMinutesHtml(
      args([section("1. Reports", [item("A. Finance", "<ul><li><p>Budget</p></li></ul>")])])
    );
    expect(html).toBe(
      "<p><strong>1. Reports</strong></p><p></p><p><strong>A. Finance:</strong></p><ul><li><p>Budget</p></li></ul>"
    );
  });

  it("writes an item with no notes as its title alone, without a colon", () => {
    const html = buildFinalizedMinutesHtml(
      args([section("1. Opening", [item("A. Pledge"), item("B. Roll Call", "<p>Present.</p>")])])
    );
    expect(html).toBe(
      "<p><strong>1. Opening</strong></p><p></p>" +
        "<p><strong>A. Pledge</strong></p><p></p>" +
        "<p><strong>B. Roll Call:</strong> Present.</p>"
    );
  });

  it("prints each line of the motion as its own paragraph", () => {
    const html = buildFinalizedMinutesHtml(
      args([
        section("2. Action", [
          item("A. Bills", "", {
            motionText: "to approve the bills",
            motionByUserId: "u1",
            secondedByUserId: "u2",
            votes: { u1: "yes", u2: "yes" },
            motionResult: "CARRIED",
          }),
        ]),
      ])
    );
    // No notes, so no colon; a blank line, then the motion's lines as one block.
    expect(html).toContain("<p><strong>A. Bills</strong></p><p></p><p>Ruth Delgado made");
    expect(html).not.toMatch(/<br/);
    expect(html).toContain(
      "bills.\u201D</p><p><strong>AYES: </strong>Marcus Chen, Ruth Delgado.</p><p><strong>Motion carried.</strong></p>"
    );
    // The document's last blank line is trimmed: it would separate nothing.
    expect(html.endsWith("<p><strong>Motion carried.</strong></p>")).toBe(true);
  });

  it("writes the motion in the district's chosen style", () => {
    const motion = item("A. Bills", "", {
      motionText: "to approve the bills",
      motionByUserId: "u1",
      secondedByUserId: "u2",
      votes: { u1: "yes", u2: "yes" },
      motionResult: "CARRIED",
    });
    const html = (motionStyle: MinutesDocxArgs["motionStyle"]) =>
      buildFinalizedMinutesHtml({ ...args([section("2. Action", [motion])]), motionStyle });
    expect(html("classic")).toContain(
      "<p><strong>Motion: </strong>to approve the bills <strong>Moved by: </strong>Ruth Delgado."
    );
    expect(html("summary")).toContain("<p><strong>Motion carried</strong> 2\u20130.</p>");
    expect(html("rollcall")).toContain("<p>Marcus Chen \u2014 <strong>Aye</strong></p>");
  });

  it("drops the blank lines a draft field picked up", () => {
    const html = buildFinalizedMinutesHtml(
      args([
        section("1. Opening", [item("A. Roll Call", "<p></p><p>Present.<br></p><p><br></p><p>&nbsp;</p>")], {
          notesHtml: "<p>Called to order.</p><p></p>",
        }),
      ])
    );
    expect(html).toBe(
      "<p><strong>1. Opening</strong></p><p></p><p>Called to order.</p><p></p>" +
        "<p><strong>A. Roll Call:</strong> Present.</p>"
    );
  });

  it("skips a section with nothing under it, as the .docx does", () => {
    const html = buildFinalizedMinutesHtml(args([section("9. Empty", [])]));
    expect(html).toBe("");
  });

  it("drops the prefixes in narrative style", () => {
    const html = buildFinalizedMinutesHtml(
      args([section("1. Opening", [item("A. Roll Call", "<p>Present.</p>")])], "narrative")
    );
    expect(html).toContain("<p><strong>Opening</strong></p>");
    expect(html).toContain("<strong>Roll Call:</strong>");
  });

  it("escapes titles and strips anything the editor could not have written", () => {
    const html = buildFinalizedMinutesHtml(
      args([section("<img src=x onerror=alert(1)>", [item("A. <b>x</b>", '<p onclick="x()">hi</p><script>bad()</script>')])])
    );
    expect(html).not.toMatch(/<img|<script|onclick/);
    expect(html).toContain("&lt;img");
  });
});

describe("stripEmptyBlocks", () => {
  it("removes empty list items, then the list they leave empty", () => {
    expect(stripEmptyBlocks("<ul><li><p></p></li></ul><p>Kept</p>")).toBe("<p>Kept</p>");
    expect(stripEmptyBlocks("<ul><li><p>a</p></li><li><p><br></p></li></ul>")).toBe(
      "<ul><li><p>a</p></li></ul>"
    );
  });

  it("leaves a break in the middle of a paragraph alone", () => {
    expect(stripEmptyBlocks("<p>one<br>two</p>")).toBe("<p>one<br>two</p>");
  });
});

describe("finalizedHtmlToText", () => {
  it("puts each block on its own line and a hard break on a new one", () => {
    expect(finalizedHtmlToText("<h2>1. Opening</h2><p><strong>A. Roll:</strong> ok<br>next</p>")).toBe(
      "1. Opening\nA. Roll: ok\nnext"
    );
  });

  it("reads back as one line per heading and per item lead", () => {
    const html = buildFinalizedMinutesHtml(
      args([
        section("1. Open", [item("A. Public item", "<p>Visible.</p>")]),
        section("2. Closed Session", [item("A. Litigation", "<p>Discussed.</p>")]),
      ])
    );
    expect(finalizedHtmlToText(html).split("\n")).toEqual([
      "1. Open",
      "A. Public item: Visible.",
      "2. Closed Session",
      "A. Litigation: Discussed.",
    ]);
  });
});
