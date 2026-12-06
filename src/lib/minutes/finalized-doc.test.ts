import { describe, expect, it } from "vitest";
import { LETTERHEAD_MAX_LINE, parseLetterhead } from "./finalized-doc";

const head = {
  title: "Finance Committee Meeting Minutes",
  districtName: "Westside CSD",
  dateLine: "Monday, June 2, 2025",
  timeLine: "6:00 PM",
  locationLine: "",
};

describe("parseLetterhead", () => {
  it("keeps a well-formed header, empty lines included", () => {
    expect(parseLetterhead(head)).toEqual(head);
  });

  it("collapses whitespace and line breaks into one line", () => {
    expect(parseLetterhead({ ...head, title: "  A\n  B  " })?.title).toBe("A B");
  });

  it("caps a line's length", () => {
    const long = parseLetterhead({ ...head, locationLine: "x".repeat(LETTERHEAD_MAX_LINE + 50) });
    expect(long?.locationLine).toHaveLength(LETTERHEAD_MAX_LINE);
  });

  it("refuses anything that is not an object of strings", () => {
    expect(parseLetterhead(null)).toBeNull();
    expect(parseLetterhead("title")).toBeNull();
    expect(parseLetterhead({ ...head, timeLine: 5 })).toBeNull();
    expect(parseLetterhead({ title: "only" })).toBeNull();
  });
});
