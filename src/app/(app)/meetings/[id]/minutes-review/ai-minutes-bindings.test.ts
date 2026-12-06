import { describe, expect, it } from "vitest";
import { aiBlockLabels, aiBlocksByEntry, sectionKeyFor } from "./ai-minutes-bindings";

const sections = [
  { id: "s1", items: [{ id: "a" }, { id: "b" }] },
  { id: "s2", items: [{ id: "c" }, { id: "d" }] },
] as never[];

describe("sectionKeyFor", () => {
  it("is the section itself on a section header", () => {
    expect(sectionKeyFor("section:s2", sections)).toBe("section:s2");
  });

  it("is the section holding an item", () => {
    expect(sectionKeyFor("item:b", sections)).toBe("section:s1");
    expect(sectionKeyFor("item:d", sections)).toBe("section:s2");
  });

  it("is null with nothing active or an unknown item", () => {
    expect(sectionKeyFor(null, sections)).toBeNull();
    expect(sectionKeyFor("item:zz", sections)).toBeNull();
  });
});

describe("aiBlockLabels", () => {
  const agenda = [
    { id: "s3", title: "3. Consent Agenda", items: [{ id: "a", title: "A. Approval of Minutes" }, { id: "b", title: "B. Bills Payable" }] },
    { id: "s4", title: "4. Reports", items: [{ id: "c", title: "A. Enrollment" }] },
  ] as never[];

  it("labels item blocks with the agenda's section and item title, not the model's", () => {
    const labels = aiBlockLabels(new Map([[0, "item:b"], [1, "item:c"], [2, "section:s4"]]), agenda);
    expect(labels.get(0)).toEqual({ sectionKey: "section:s3", sectionNumber: "3", sectionName: "Consent Agenda", itemTitle: "B. Bills Payable" });
    expect(labels.get(1)?.itemTitle).toBe("A. Enrollment");
    expect(labels.get(2)).toMatchObject({ sectionKey: "section:s4", itemTitle: null });
  });

  it("leaves blocks that matched no agenda entry unlabelled", () => {
    expect(aiBlockLabels(new Map(), agenda).size).toBe(0);
  });
});

describe("aiBlocksByEntry", () => {
  it("gives each entry its own block, and off-agenda blocks to the section they fall in", () => {
    const byBlock = new Map([
      [1, "item:a"],
      [2, "section:s2"],
      [4, "item:d"],
    ]);
    const out = aiBlocksByEntry(6, byBlock, sections);
    // Block 0 comes before any match: it joins the first section.
    expect(out.get("section:s1")).toEqual([{ idx: 0, offAgenda: true }]);
    expect(out.get("item:a")).toEqual([{ idx: 1, offAgenda: false }]);
    // Block 3 follows the section s2 block; block 5 follows item d (in s2).
    expect(out.get("section:s2")).toEqual([
      { idx: 2, offAgenda: false },
      { idx: 3, offAgenda: true },
      { idx: 5, offAgenda: true },
    ]);
    expect(out.get("item:d")).toEqual([{ idx: 4, offAgenda: false }]);
    expect(out.has("item:b")).toBe(false);
  });
});
