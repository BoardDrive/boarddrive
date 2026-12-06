import { describe, expect, it } from "vitest";
import { looksLikeHeading } from "./parse-policies";

describe("looksLikeHeading", () => {
  it("accepts a match that starts its own line", () => {
    const text = "some prose\n\n6:300 Graduation Requirements\nBody text follows.";
    const idx = text.indexOf("6:300");
    expect(looksLikeHeading(text, idx)).toBe(true);
  });

  it("rejects a match mid-line", () => {
    const text = "See policy 6:300 Graduation Requirements for details.";
    const idx = text.indexOf("6:300");
    expect(looksLikeHeading(text, idx)).toBe(false);
  });

  it("rejects a match inside a Cross Ref. paragraph, even wrapped across lines", () => {
    const text = [
      "6:235 Access to Electronic Networks",
      "",
      "Body text of policy 6:235 goes here.",
      "",
      "Cross Ref.: 1:30, School District Philosophy;",
      "6:300 Graduation Requirements",
      "",
      "6:300 Graduation Requirements",
      "Real body text for 6:300.",
    ].join("\n");
    const matches = [...text.matchAll(/6:300 Graduation Requirements/g)];
    expect(matches).toHaveLength(2);

    const [crossRefMatch, realHeadingMatch] = matches;
    expect(looksLikeHeading(text, crossRefMatch.index!)).toBe(false);
    expect(looksLikeHeading(text, realHeadingMatch.index!)).toBe(true);
  });
});
