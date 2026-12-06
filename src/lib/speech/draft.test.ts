import { describe, expect, it } from "vitest";
import { composeDictatedText } from "./draft";

/**
 * The rules a dictating field has to hold to, none of which are obvious from
 * watching it work once in Chrome:
 *
 *  - typing is never destroyed by speaking (or the mic becomes a thing people
 *    are afraid to press mid-sentence);
 *  - the engine's ragged spacing never reaches the box;
 *  - the field's own length cap applies to spoken text too, because the
 *    `maxLength` attribute does not.
 */
describe("composeDictatedText", () => {
  it("appends speech to what was already typed", () => {
    expect(
      composeDictatedText({ base: "Move the", final: "budget item to March", interim: "" })
    ).toBe("Move the budget item to March");
  });

  it("does not double the space between typed and spoken text", () => {
    expect(
      composeDictatedText({ base: "Move the ", final: " budget item", interim: "" })
    ).toBe("Move the budget item");
  });

  it("shows interim text after the settled transcript", () => {
    expect(
      composeDictatedText({ base: "", final: "Publish the", interim: " agenda" })
    ).toBe("Publish the agenda");
  });

  it("collapses the ragged spacing Chrome returns between fragments", () => {
    expect(
      composeDictatedText({ base: "", final: " open  the agenda ", interim: "  and publish  it" })
    ).toBe("open the agenda and publish it");
  });

  it("leaves an empty field empty while nothing has been said", () => {
    expect(composeDictatedText({ base: "", final: "", interim: "" })).toBe("");
  });

  it("preserves typed text untouched when nothing has been said yet", () => {
    // Interior spacing is the user's, not the engine's — only the trailing
    // space is dropped, and only because a spoken word would follow it.
    expect(composeDictatedText({ base: "Move  the item", final: "", interim: "" })).toBe(
      "Move  the item"
    );
  });

  it("stops at the field's cap instead of sailing past it", () => {
    expect(
      composeDictatedText({ base: "", final: "abcdefghij", interim: "", maxChars: 4 })
    ).toBe("abcd");
  });

  it("counts already-typed text against the cap", () => {
    expect(
      composeDictatedText({ base: "abcde", final: "fghij", interim: "", maxChars: 8 })
    ).toBe("abcde fg");
  });

  it("leaves text alone when it is under the cap", () => {
    expect(composeDictatedText({ base: "", final: "short", interim: "", maxChars: 400 })).toBe(
      "short"
    );
  });
});
