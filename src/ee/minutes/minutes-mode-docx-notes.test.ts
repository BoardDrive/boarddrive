import { describe, expect, it } from "vitest";
import { buildMinutesModeDocx } from "./minutes-mode-docx";
import type { MinutesModeSection } from "./minutes-mode-docx";

/**
 * An untouched notes field exports the agenda's public description; one the
 * secretary emptied must export nothing. Asserted on the rendered file, since
 * the bug was a deleted description reappearing in the exported minutes.
 */
async function documentXml(buf: Buffer): Promise<string> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  return zip.file("word/document.xml")!.async("string");
}

function build(sectionNotes: string, itemNotes: string, style?: "outline" | "narrative") {
  const sections: MinutesModeSection[] = [
    {
      title: "1. Opening",
      notesHtml: sectionNotes,
      descriptionHtml: "<p>Section public description</p>",
      motionText: "",
      recommendedAction: "",
      motionByUserId: null,
      secondedByUserId: null,
      votes: {},
      motionResult: null,
      votedAt: null,
      items: [
        {
          title: "A. Welcome",
          notesHtml: itemNotes,
          descriptionHtml: "<p>Item public description</p>",
          motionText: "",
          recommendedAction: "",
          recommendedActionType: "STATEMENT",
          motionByUserId: null,
          secondedByUserId: null,
          votes: {},
          motionResult: null,
          votedAt: null,
        },
      ],
    },
  ];
  return buildMinutesModeDocx({
    districtName: "Example CUSD 1",
    meetingTitle: "Regular Board Meeting",
    meetingDate: "2026-09-14",
    memberNames: {},
    sections,
    style,
  });
}

describe("notes vs. the public description", () => {
  it("exports the description while the notes were never written", async () => {
    const xml = await documentXml(await build("", ""));
    expect(xml).toContain("Section public description");
    expect(xml).toContain("Item public description");
  });

  it("does not bring back a description the secretary deleted", async () => {
    const xml = await documentXml(await build("<p></p>", "<p></p>"));
    expect(xml).not.toContain("public description");
    expect(xml).toContain("A. Welcome");
  });
});

describe("export style", () => {
  it("outline keeps the agenda prefixes and indents the item", async () => {
    const xml = await documentXml(await build("", "<p>Hello</p>", "outline"));
    expect(xml).toContain("1. Opening");
    expect(xml).toContain("A. Welcome: ");
    expect(xml).toContain('w:left="360"');
  });

  it("is outline when no style is given", async () => {
    const xml = await documentXml(await build("", "<p>Hello</p>"));
    expect(xml).toContain("1. Opening");
    expect(xml).toContain('w:left="360"');
  });

  it("narrative drops the prefixes and every indent", async () => {
    const xml = await documentXml(await build("", "<p>Hello</p>", "narrative"));
    expect(xml).not.toContain("1. Opening");
    expect(xml).not.toContain("A. Welcome");
    expect(xml).toContain("Opening");
    expect(xml).toContain("Welcome: ");
    expect(xml).not.toContain('w:left="360"');
  });
});
