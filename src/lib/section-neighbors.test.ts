import { describe, expect, it } from "vitest";
import { resolveSectionNeighbors } from "./section-neighbors";

const SECTIONS = [
  { id: "a", title: "Call to Order", items: [{}, {}, {}] },
  { id: "b", title: "Public Comment", items: [{}, {}] },
  { id: "c", title: "Consent Agenda", items: [{}, {}, {}, {}, {}, {}] },
  { id: "d", title: "Adjournment", items: [{}] },
];

describe("resolveSectionNeighbors", () => {
  it("returns the sections either side, with their item counts", () => {
    expect(resolveSectionNeighbors(SECTIONS, "b")).toEqual({
      prev: { id: "a", title: "Call to Order", itemCount: 3 },
      next: { id: "c", title: "Consent Agenda", itemCount: 6 },
    });
  });

  it("has no previous on the first section and no next on the last", () => {
    expect(resolveSectionNeighbors(SECTIONS, "a").prev).toBeNull();
    expect(resolveSectionNeighbors(SECTIONS, "a").next?.id).toBe("b");
    expect(resolveSectionNeighbors(SECTIONS, "d").next).toBeNull();
    expect(resolveSectionNeighbors(SECTIONS, "d").prev?.id).toBe("c");
  });

  it("offers nothing for a single-section meeting", () => {
    expect(resolveSectionNeighbors([SECTIONS[0]], "a")).toEqual({ prev: null, next: null });
  });

  it("offers nothing when the active section is unknown or absent", () => {
    // Hydration: the viewer holds section stubs before the active id lands in
    // them. Answering with the second section would point somewhere wrong.
    expect(resolveSectionNeighbors(SECTIONS, "missing")).toEqual({ prev: null, next: null });
    expect(resolveSectionNeighbors(SECTIONS, null)).toEqual({ prev: null, next: null });
    expect(resolveSectionNeighbors([], "a")).toEqual({ prev: null, next: null });
  });

  it("walks the list it is given, so a filtered list cannot leak a hidden section", () => {
    // A reader who may not see "b" navigates a list without it; the pager must
    // hand them "c" from "a", never the section their role filtered out.
    const visible = [SECTIONS[0], SECTIONS[2], SECTIONS[3]];
    expect(resolveSectionNeighbors(visible, "a").next?.id).toBe("c");
    expect(resolveSectionNeighbors(visible, "c").prev?.id).toBe("a");
  });

  it("counts a section with no items as empty rather than throwing", () => {
    expect(resolveSectionNeighbors([{ id: "a", title: "A" }, { id: "b", title: "B" }], "a")).toEqual({
      prev: null,
      next: { id: "b", title: "B", itemCount: 0 },
    });
  });
});
