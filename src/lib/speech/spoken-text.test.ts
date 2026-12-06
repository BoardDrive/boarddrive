import { describe, expect, it } from "vitest";
import { countWords, interimDisplay, nextChunk, normalizeSpoken, sessionText } from "./spoken-text";

describe("normalizeSpoken", () => {
  it("collapses and trims Chrome's fragment spacing", () => {
    expect(normalizeSpoken("  open the agenda  and   publish it ")).toBe(
      "open the agenda and publish it"
    );
  });
});

describe("sessionText", () => {
  it("capitalises at the start of an empty paragraph", () => {
    expect(sessionText({ textBefore: "" }, "the board approved")).toBe("The board approved");
  });

  it("adds a space and keeps lower case mid-sentence", () => {
    expect(sessionText({ textBefore: "Staff recommend" }, "approval of the bid")).toBe(
      " approval of the bid"
    );
  });

  it("capitalises after a finished sentence", () => {
    expect(sessionText({ textBefore: "Approved last year." }, "the cost went up")).toBe(
      " The cost went up"
    );
    expect(sessionText({ textBefore: "Approved last year. " }, "the cost")).toBe("The cost");
  });

  it("returns nothing for silence", () => {
    expect(sessionText({ textBefore: "x" }, "   ")).toBe("");
  });

  it("is prefix-stable as the transcript grows", () => {
    const ctx = { textBefore: "Note." };
    const a = sessionText(ctx, "the board ");
    const b = sessionText(ctx, "the board  will vote");
    expect(b.startsWith(a)).toBe(true);
    expect(nextChunk(a, b)).toBe(" will vote");
  });
});

describe("nextChunk", () => {
  it("returns only the new tail", () => {
    expect(nextChunk("", " Hello")).toBe(" Hello");
    expect(nextChunk(" Hello", " Hello world")).toBe(" world");
    expect(nextChunk(" Hello world", " Hello world")).toBe("");
  });

  it("never asks to remove text", () => {
    expect(nextChunk("Hello world", "Hello")).toBe("");
  });
});

describe("interimDisplay", () => {
  it("shapes the tail like settled text would be", () => {
    expect(interimDisplay({ textBefore: "" }, "", "the board")).toBe("The board");
    expect(interimDisplay({ textBefore: "" }, "The board", "will vote")).toBe(" will vote");
    expect(interimDisplay({ textBefore: "" }, "The board", "  ")).toBe("");
  });
});

describe("countWords", () => {
  it("counts words", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("  one two  three ")).toBe(3);
  });
});
