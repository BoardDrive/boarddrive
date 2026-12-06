import { describe, expect, it } from "vitest";
import { buildSummarySections } from "./summary-model";

const meeting = {
  sections: [
    {
      title: "Business",
      isPrivate: false,
      items: [
        { title: "A. Budget", isPrivate: false, itemSummary: "<p>Budget summary</p>" },
        { title: "B. Roll call", isPrivate: false, itemSummary: null },
        { title: "C. Personnel", isPrivate: true, itemSummary: "<p>Named employee</p>" },
      ],
    },
    {
      title: "Closed Session",
      isPrivate: true,
      items: [{ title: "A. Litigation", isPrivate: false, itemSummary: "<p>Settlement terms</p>" }],
    },
    { title: "Adjourn", isPrivate: false, items: [{ title: "A. Adjourn", isPrivate: false, itemSummary: null }] },
  ],
};

describe("buildSummarySections", () => {
  it("full: everything with a summary, closed session included, as the board sees it", () => {
    const out = buildSummarySections(meeting, "full");
    const text = JSON.stringify(out);
    expect(text).toContain("Budget summary");
    expect(text).toContain("Named employee");
    expect(text).toContain("Settlement terms");
    expect(out.find((s) => s.title === "Closed Session")?.isPrivate).toBe(true);
  });

  it("open: drops closed-session sections and private items outright", () => {
    const text = JSON.stringify(buildSummarySections(meeting, "open"));
    expect(text).toContain("Budget summary");
    expect(text).not.toContain("Named employee");
    expect(text).not.toContain("Settlement terms");
    expect(text).not.toContain("Closed Session");
    expect(text).not.toContain("Personnel");
  });

  it("splits the item letter and skips items and sections with no summary", () => {
    const out = buildSummarySections(meeting, "open");
    expect(out.map((s) => s.title)).toEqual(["Business"]);
    expect(out[0].items).toEqual([{ letter: "A.", title: "Budget", summary: "<p>Budget summary</p>" }]);
  });
});
