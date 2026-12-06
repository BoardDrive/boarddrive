import { describe, expect, it } from "vitest";
import {
  SEGMENTED_FALLBACK_KEY,
  readSegmentedFallback,
  segmentedFallbackNotice,
} from "./minutes-fallback";

describe("readSegmentedFallback", () => {
  it("reads the reason the workflow recorded", () => {
    const payload = JSON.stringify({ runner: "segmented", [SEGMENTED_FALLBACK_KEY]: "no-timestamps" });
    expect(readSegmentedFallback(payload)).toBe("no-timestamps");
  });

  it("is null for a run that did not fall back, or an unreadable payload", () => {
    expect(readSegmentedFallback(JSON.stringify({ runner: "segmented" }))).toBeNull();
    expect(readSegmentedFallback("not json")).toBeNull();
    expect(readSegmentedFallback(null)).toBeNull();
  });
});

describe("segmentedFallbackNotice", () => {
  it("names the missing timestamps, and gives other failures a general message", () => {
    expect(segmentedFallbackNotice("no-timestamps")).toMatch(/no timestamps/);
    expect(segmentedFallbackNotice("model-disagreement")).not.toMatch(/timestamps/);
  });
});
