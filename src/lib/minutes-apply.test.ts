import { describe, it, expect } from "vitest";
import { hasText, motionWithQuote, notesWithVersion, versionHtml } from "./minutes-apply";

describe("notesWithVersion", () => {
  it("replaces whatever is there", () => {
    expect(notesWithVersion("<p>My own notes.</p>", "The Board approved it.", "replace")).toBe(
      "<p>The Board approved it.</p>"
    );
  });

  it("appends after existing notes", () => {
    expect(notesWithVersion("<p>My own notes.</p>", "The Board approved it.", "append")).toBe(
      "<p>My own notes.</p><p>The Board approved it.</p>"
    );
  });

  it("treats an empty editor as empty rather than appending after a blank paragraph", () => {
    expect(notesWithVersion("<p></p>", "Text.", "append")).toBe("<p>Text.</p>");
    expect(notesWithVersion("", "Text.", "append")).toBe("<p>Text.</p>");
  });

  it("escapes the AI text so it can never become markup", () => {
    expect(versionHtml("a < b & <script>")).toBe("<p>a &lt; b &amp; &lt;script&gt;</p>");
  });
});

describe("hasText", () => {
  it("ignores tags and non-breaking spaces", () => {
    expect(hasText("<p>&nbsp;</p>")).toBe(false);
    expect(hasText("<p><br></p>")).toBe(false);
    expect(hasText("<p>x</p>")).toBe(true);
  });
});

describe("motionWithQuote", () => {
  it("replaces what the field shows", () => {
    expect(motionWithQuote("to approve the bills", "I move to adjourn", "replace")).toBe("I move to adjourn");
  });

  it("appends after what is there, on the same line", () => {
    expect(motionWithQuote("to approve the bills ", "as amended", "append")).toBe("to approve the bills as amended");
  });

  it("appending to an empty field is just the quote", () => {
    expect(motionWithQuote("  ", "I move to adjourn", "append")).toBe("I move to adjourn");
  });
});
