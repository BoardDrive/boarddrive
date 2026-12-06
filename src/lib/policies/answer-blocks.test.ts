import { describe, expect, it } from "vitest";
import { parseAnswerBlocks } from "./answer-blocks";

describe("parseAnswerBlocks", () => {
  it("keeps a plain answer as one paragraph", () => {
    expect(parseAnswerBlocks("The Board must approve it first.")).toEqual([
      { type: "p", text: "The Board must approve it first." },
    ]);
  });

  it("reads the shape the prompt asks for — lead sentence then bullets", () => {
    const answer = [
      "Purchases over $25,000 require competitive bidding.",
      "- The Superintendent may not execute the contract first.",
      "- The Board votes at a regular meeting.",
    ].join("\n");

    expect(parseAnswerBlocks(answer)).toEqual([
      { type: "p", text: "Purchases over $25,000 require competitive bidding." },
      {
        type: "ul",
        items: [
          "The Superintendent may not execute the contract first.",
          "The Board votes at a regular meeting.",
        ],
      },
    ]);
  });

  it("accepts the bullet markers a model actually emits", () => {
    const blocks = parseAnswerBlocks("- dash\n• bullet\n* star");
    expect(blocks).toEqual([{ type: "ul", items: ["dash", "bullet", "star"] }]);
  });

  it("rejoins a hard-wrapped sentence rather than splitting it", () => {
    const blocks = parseAnswerBlocks("The Board shall give\nseven days notice.");
    expect(blocks).toEqual([{ type: "p", text: "The Board shall give seven days notice." }]);
  });

  it("starts a new paragraph after a list instead of extending the last item", () => {
    const blocks = parseAnswerBlocks("Lead.\n- one\n- two\nClosing remark.");
    expect(blocks).toEqual([
      { type: "p", text: "Lead." },
      { type: "ul", items: ["one", "two"] },
      { type: "p", text: "Closing remark." },
    ]);
  });

  it("does not interpret anything else as markdown", () => {
    // A stray asterisk inside quoted policy language must stay literal.
    const quoted = 'Policy 4:60 says "the Board *may* waive the requirement".';
    expect(parseAnswerBlocks(quoted)).toEqual([{ type: "p", text: quoted }]);
  });

  it("drops blank lines and empty bullet markers", () => {
    expect(parseAnswerBlocks("Lead.\n\n-   \n- real item")).toEqual([
      { type: "p", text: "Lead." },
      { type: "ul", items: ["real item"] },
    ]);
  });

  it("returns nothing for empty or whitespace-only text", () => {
    expect(parseAnswerBlocks("")).toEqual([]);
    expect(parseAnswerBlocks("   \n\n  ")).toEqual([]);
  });
});
