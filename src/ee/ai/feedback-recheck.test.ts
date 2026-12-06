import { describe, expect, it } from "vitest";
import { itemFindingsFromRecheck, mergeItemRecheck } from "./feedback-recheck";
import type { FeedbackFinding } from "./feedback-shared";

const f = (id: string, itemId: string | undefined, category: FeedbackFinding["category"] = "clarity"): FeedbackFinding => ({
  id,
  severity: "warning",
  category,
  scope: itemId ? { itemId } : {},
  title: id,
  detail: "d",
});

describe("item re-check", () => {
  it("keeps only findings about the item, drops whole-agenda categories, and renames ids", () => {
    const out = itemFindingsFromRecheck(
      [f("a", "i1"), f("b", "i2"), f("c", "i1", "duplication"), f("d", undefined)],
      "i1",
      "x1"
    );
    expect(out.map((x) => x.id)).toEqual(["rcx1-a"]);
  });

  it("replaces only that item's findings and leaves the rest and the summary alone", () => {
    const existing = { summary: "S", findings: [f("old1", "i1"), f("keep", "i2"), f("sec", undefined)] };
    const { content } = mergeItemRecheck(existing, "i1", [f("new", "i1")], []);
    expect(content.summary).toBe("S");
    expect(content.findings.map((x) => x.id)).toEqual(["keep", "sec", "new"]);
  });

  it("drops fixed marks on the item but keeps its ignored marks and other items' marks", () => {
    const acks = [
      { key: "i1:clarity", resolution: "fixed" as const },
      { key: "i1:consent", resolution: "ignored" as const },
      { key: "i2:clarity", resolution: "fixed" as const },
    ];
    const { acks: kept } = mergeItemRecheck({ summary: "", findings: [] }, "i1", [], acks);
    expect(kept.map((a) => a.key)).toEqual(["i1:consent", "i2:clarity"]);
  });
});
