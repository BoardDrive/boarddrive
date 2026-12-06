import { describe, expect, it } from "vitest";

import { asParagraphs } from "./notes-section";

describe("asParagraphs", () => {
  it("wraps a motion saved as bare text", () => {
    expect(asParagraphs("I move to adjourn.")).toBe("<p>I move to adjourn.</p>");
  });

  it("leaves paragraph HTML alone", () => {
    expect(asParagraphs("<p>One.</p><p>Two.</p>")).toBe("<p>One.</p><p>Two.</p>");
  });

  it("drops the empty paragraph a trailing blank line leaves", () => {
    expect(asParagraphs("<p>I move to adjourn.</p><p></p>")).toBe("<p>I move to adjourn.</p>");
    expect(asParagraphs("<p>I move to adjourn.</p><p><br></p>")).toBe("<p>I move to adjourn.</p>");
    expect(asParagraphs('<p>I move.</p><p class="x"> &nbsp; </p>\n')).toBe("<p>I move.</p>");
  });

  it("drops empty paragraphs between real ones too", () => {
    expect(asParagraphs("<p>One.</p><p></p><p>Two.</p>")).toBe("<p>One.</p><p>Two.</p>");
  });
});
