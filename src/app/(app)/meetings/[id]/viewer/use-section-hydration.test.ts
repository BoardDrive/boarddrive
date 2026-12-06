import { describe, expect, it } from "vitest";

import { initialLoadedIds } from "./use-section-hydration";

/**
 * The content pane renders "Loading section…" for any section not in this set
 * (`sectionPending` in agenda-viewer-client.tsx), so what a null
 * `initialLoadedSectionId` means here is the difference between the demo
 * viewer showing an agenda and showing a permanent loading line.
 */
describe("initialLoadedIds", () => {
  const sections = [{ id: "s1" }, { id: "s2" }, { id: "s3" }];

  it("marks only the server-rendered section loaded when one was named", () => {
    expect([...initialLoadedIds(sections, "s1")]).toEqual(["s1"]);
  });

  it("marks every section loaded when there is nothing to fetch", () => {
    // The demo hands over the whole graph from the browser store; null means
    // "complete", not "empty".
    expect([...initialLoadedIds(sections, null)]).toEqual(["s1", "s2", "s3"]);
  });

  it("returns an empty set for a meeting with no sections", () => {
    expect(initialLoadedIds([], null).size).toBe(0);
  });
});
