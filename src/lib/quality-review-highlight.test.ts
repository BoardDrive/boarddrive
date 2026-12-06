import { describe, expect, it } from "vitest";
import {
  findOffsets,
  isHighlightField,
  setPendingHighlight,
  takePendingHighlight,
} from "./quality-review-highlight";

describe("quality review highlight", () => {
  it("finds every occurrence of every quoted text", () => {
    expect(findOffsets("recieve the recieve and Aprtil", ["recieve", "Aprtil"])).toEqual([
      [0, 7],
      [12, 19],
      [24, 30],
    ]);
    expect(findOffsets("fine", [""])).toEqual([]);
  });

  it("hands the note over once, and only for its own item", () => {
    setPendingHighlight({ itemId: "a", field: "title", finds: ["x"] });
    expect(takePendingHighlight("b")).toBeNull();
    setPendingHighlight({ itemId: "a", field: "title", finds: ["x"] });
    expect(takePendingHighlight("a")?.finds).toEqual(["x"]);
    expect(takePendingHighlight("a")).toBeNull();
  });

  it("knows which fix fields the item page shows", () => {
    expect(isHighlightField("recommendedAction")).toBe(true);
    expect(isHighlightField("itemSummary")).toBe(false);
  });
});
