import { describe, expect, it } from "vitest";
import {
  countWords,
  recommendForSummary,
  recommendationReason,
  SUMMARY_MIN_WORDS,
} from "./summary-recommendation";

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("countWords", () => {
  it("counts words after stripping markup", () => {
    expect(countWords("<p>One <b>two</b>&nbsp;three</p><p>four</p>")).toBe(4);
  });
  it("is zero for empty, blank and missing values", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("<p> </p>")).toBe(0);
    expect(countWords(null)).toBe(0);
    expect(countWords(undefined)).toBe(0);
  });
});

describe("recommendForSummary", () => {
  it("recommends an item with an attachment, whatever its action type", () => {
    expect(recommendForSummary({ attachmentCount: 2, recommendedActionType: "MOTION" })).toBe(true);
    expect(recommendForSummary({ attachmentCount: 1, recommendedActionType: "STATEMENT" })).toBe(true);
  });

  it("does not recommend a motion with nothing behind it — public comment carries motion text too", () => {
    expect(recommendForSummary({ attachmentCount: 0, recommendedActionType: "MOTION" })).toBe(false);
  });

  it("recommends a long Private note in place of an uploaded memo", () => {
    expect(
      recommendForSummary({
        attachmentCount: 0,
        recommendedActionType: "STATEMENT",
        privateNoteWords: SUMMARY_MIN_WORDS + 1,
      })
    ).toBe(true);
  });

  it("recommends a long public description", () => {
    expect(
      recommendForSummary({
        attachmentCount: 0,
        recommendedActionType: "MOTION",
        descriptionWords: SUMMARY_MIN_WORDS + 1,
      })
    ).toBe(true);
  });

  it("needs MORE than the threshold, not exactly it", () => {
    const at = { attachmentCount: 0, recommendedActionType: "STATEMENT" as const };
    expect(recommendForSummary({ ...at, privateNoteWords: SUMMARY_MIN_WORDS })).toBe(false);
    expect(recommendForSummary({ ...at, descriptionWords: SUMMARY_MIN_WORDS })).toBe(false);
  });

  it("never recommends a roll call, however much it carries", () => {
    expect(
      recommendForSummary({
        attachmentCount: 3,
        recommendedActionType: "ROLL_CALL",
        privateNoteWords: 100,
        descriptionWords: 100,
      })
    ).toBe(false);
  });
});

describe("recommendationReason", () => {
  it("names each thing that put the item in", () => {
    expect(
      recommendationReason({
        attachmentCount: 1,
        recommendedActionType: "MOTION",
        privateNoteWords: 38,
        descriptionWords: 52,
      })
    ).toBe("1 attachment · Private note, 38 words · Description, 52 words");
    expect(recommendationReason({ attachmentCount: 3, recommendedActionType: "MOTION" })).toBe("3 attachments");
  });

  it("says why an item is out", () => {
    expect(recommendationReason({ attachmentCount: 0, recommendedActionType: "MOTION", privateNoteWords: 5 })).toBe(
      "Nothing to draw on"
    );
    expect(recommendationReason({ attachmentCount: 2, recommendedActionType: "ROLL_CALL" })).toBe("Roll call");
  });

  it("agrees with recommendForSummary", () => {
    const item = { attachmentCount: 0, recommendedActionType: "MOTION" as const, descriptionWords: 30 };
    expect(recommendForSummary(item)).toBe(true);
    expect(recommendationReason(item)).not.toBe("Nothing to draw on");
    expect(words(21).split(" ")).toHaveLength(21);
  });
});
