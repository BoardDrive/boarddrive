import { describe, it, expect } from "vitest";
import {
  formatAligningStep,
  formatWritingStep,
  minutesStatusLines,
  parseAligningStep,
  parseWritingStep,
  stepFraction,
} from "./minutes-progress";

describe("counted steps", () => {
  it("round-trip and fit the varchar(64) column", () => {
    const p = { sections: { done: 4, total: 11 }, items: { done: 18, total: 37 } };
    expect(formatWritingStep(p)).toBe("writing:4/11:18/37");
    expect(formatAligningStep(p)).toBe("aligning:4/11:18/37");
    expect(parseWritingStep(formatWritingStep(p))).toEqual(p);
    expect(parseAligningStep(formatAligningStep(p))).toEqual(p);
    expect(formatWritingStep({ sections: { done: 999, total: 999 }, items: { done: 9999, total: 9999 } }).length)
      .toBeLessThanOrEqual(64);
  });

  it("clamps a count that ran past its total", () => {
    expect(parseWritingStep("writing:12/11:40/37")).toEqual({
      sections: { done: 11, total: 11 },
      items: { done: 37, total: 37 },
    });
  });

  it("keeps the two phases apart and ignores anything else", () => {
    expect(parseWritingStep("aligning:1/2:3/4")).toBeNull();
    expect(parseAligningStep("writing:1/2:3/4")).toBeNull();
    expect(parseWritingStep("align-sections")).toBeNull();
    expect(parseWritingStep("writing:garbage")).toBeNull();
    expect(parseWritingStep(null)).toBeNull();
  });
});

describe("minutesStatusLines", () => {
  it("names the source while the transcript resolves", () => {
    expect(minutesStatusLines("resolve-transcript", "video")[0]).toMatch(/YouTube captions/);
    expect(minutesStatusLines("resolve-transcript", "audio")[0]).toMatch(/Transcribing the audio/);
    expect(minutesStatusLines("resolve-transcript", "previous")[0]).toMatch(/last run/);
  });

  it("gives the silent alignment several lines to show in turn", () => {
    expect(minutesStatusLines("align-sections", null).length).toBeGreaterThan(3);
  });

  it("counts once the alignment starts answering", () => {
    expect(minutesStatusLines("aligning:5/11:20/44", null)).toEqual([
      "Matching the agenda to the recording — found 5 of 11 sections · 20 of 44 items",
    ]);
  });

  it("counts sections and items while writing", () => {
    expect(minutesStatusLines("writing:4/11:18/37", "audio")).toEqual([
      "Writing the minutes — 4 of 11 sections · 18 of 37 items",
    ]);
    expect(minutesStatusLines("writing:1/1:0/0", null)).toEqual(["Writing the minutes — 1 of 1 section"]);
  });

  it("says nothing for a step it does not know", () => {
    expect(minutesStatusLines("something-new", null)).toEqual([]);
  });
});

describe("stepFraction", () => {
  it("follows items when there are any, in either counted phase", () => {
    expect(stepFraction("writing:1/4:10/40")).toBe(0.25);
    expect(stepFraction("aligning:1/4:30/40")).toBe(0.75);
    expect(stepFraction("writing:2/4:0/0")).toBe(0.5);
    expect(stepFraction("align-sections")).toBeNull();
  });
});
