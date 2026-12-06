import { describe, it, expect } from "vitest";
import { htmlToRunLines, runStyle } from "./toc-generator";

/**
 * These pin the inline-mark round trip that lets the item editor offer
 * Italic and Underline at all. Italic disabled the mark for years precisely
 * because this parser dropped it: text survived, the slant didn't, so a
 * staffer would italicise something and watch it come out flat in the board
 * agenda with no warning. A PDF is awkward to assert against, so assert the
 * runs instead.
 */
describe("htmlToRunLines inline marks", () => {
  const runsOf = (html: string) => htmlToRunLines(html).flatMap((l) => l.runs);

  it("marks a bold run", () => {
    expect(runsOf("<p>plain <strong>heavy</strong></p>")).toEqual([
      { text: "plain ", bold: false, italic: false, underline: false },
      { text: "heavy", bold: true, italic: false, underline: false },
    ]);
  });

  it("marks an italic run from both <em> and <i>", () => {
    expect(runsOf("<p><em>slanted</em></p>")).toEqual([
      { text: "slanted", bold: false, italic: true, underline: false },
    ]);
    expect(runsOf("<p><i>slanted</i></p>")).toEqual([
      { text: "slanted", bold: false, italic: true, underline: false },
    ]);
  });

  it("marks an underline run", () => {
    expect(runsOf("<p><u>lined</u></p>")).toEqual([
      { text: "lined", bold: false, italic: false, underline: true },
    ]);
  });

  it("carries bold, italic and underline together", () => {
    // Inter registers a BoldItalic face, so bold+italic resolves rather than
    // falling back to one mark or the other. Underline needs no font face —
    // react-pdf draws it as a line independent of the font.
    expect(runsOf("<p><strong><em><u>all three</u></em></strong></p>")).toEqual([
      { text: "all three", bold: true, italic: true, underline: true },
    ]);
  });

  it("keeps the outer mark when the same mark nests", () => {
    // Tiptap can emit a marked run inside an already-marked block. With a
    // boolean flag the inner closing tag cleared it and un-bolded the rest of
    // the line; depth counting is what makes "tail" still bold here.
    expect(runsOf("<p><strong>head <strong>in</strong> tail</strong></p>")).toEqual([
      { text: "head ", bold: true, italic: false, underline: false },
      { text: "in", bold: true, italic: false, underline: false },
      { text: " tail", bold: true, italic: false, underline: false },
    ]);
  });

  it("leaves unmarked text unmarked", () => {
    expect(runsOf("<p>nothing special</p>")).toEqual([
      { text: "nothing special", bold: false, italic: false, underline: false },
    ]);
  });

  it("does not treat an unrelated tag as a mark, and keeps its text", () => {
    // <s> is deliberately not tracked — strike is disabled in the editor for
    // exactly this reason. The words must still survive.
    expect(runsOf("<p><s>struck</s></p>")).toEqual([
      { text: "struck", bold: false, italic: false, underline: false },
    ]);
  });
});

describe("runStyle", () => {
  it("returns undefined for an unmarked run", () => {
    expect(runStyle({ text: "x", bold: false, italic: false, underline: false })).toBeUndefined();
  });

  it("maps each mark to its react-pdf property", () => {
    expect(runStyle({ text: "x", bold: true, italic: false, underline: false })).toEqual({
      fontWeight: "bold",
    });
    expect(runStyle({ text: "x", bold: false, italic: true, underline: false })).toEqual({
      fontStyle: "italic",
    });
    expect(runStyle({ text: "x", bold: false, italic: false, underline: true })).toEqual({
      textDecoration: "underline",
    });
    expect(runStyle({ text: "x", bold: true, italic: true, underline: true })).toEqual({
      fontWeight: "bold",
      fontStyle: "italic",
      textDecoration: "underline",
    });
  });
});
