import { describe, expect, it } from "vitest";
import { notesWritten, resolveNotes } from "./minutes-notes";

describe("resolveNotes", () => {
  it("falls back to the description while the notes were never written", () => {
    expect(resolveNotes("", "<p>Public text</p>")).toBe("<p>Public text</p>");
    expect(resolveNotes(null, "<p>Public text</p>")).toBe("<p>Public text</p>");
  });

  it("keeps a deleted description deleted", () => {
    // What the editor stores when the secretary clears the field.
    expect(resolveNotes("<p></p>", "<p>Public text</p>")).toBe("<p></p>");
    expect(notesWritten("<p></p>")).toBe(true);
  });

  it("prefers written notes", () => {
    expect(resolveNotes("<p>Mine</p>", "<p>Public text</p>")).toBe("<p>Mine</p>");
  });

  it("ignores a description with no text", () => {
    expect(resolveNotes("", "<p> </p>")).toBe("");
  });
});
