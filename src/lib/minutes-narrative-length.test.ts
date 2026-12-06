import { describe, it, expect } from "vitest";
import {
  parseMinutesNarrativeLength,
  detailLevelForLength,
  MINUTES_NARRATIVE_LENGTH_OPTIONS,
  MINUTES_NARRATIVE_LENGTHS,
} from "./minutes-narrative-length";

describe("minutes narrative length setting", () => {
  it("reads unset or unknown values as detailed", () => {
    expect(parseMinutesNarrativeLength(null)).toBe("detailed");
    expect(parseMinutesNarrativeLength("")).toBe("detailed");
    expect(parseMinutesNarrativeLength("legal")).toBe("detailed");
    expect(parseMinutesNarrativeLength("brief")).toBe("brief");
  });

  it("maps to the pipeline's existing wire values", () => {
    expect(detailLevelForLength("detailed")).toBe("summary");
    expect(detailLevelForLength("brief")).toBe("brief");
  });

  it("offers every stored value", () => {
    expect(MINUTES_NARRATIVE_LENGTH_OPTIONS.map((o) => o.value).sort()).toEqual([...MINUTES_NARRATIVE_LENGTHS].sort());
  });
});
