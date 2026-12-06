import { describe, expect, it } from "vitest";
import { renumberMeetingSections, renumberSectionItems } from "./agenda-renumber";

type Row = { id: string; title: string; sortOrder: number };

/**
 * Just enough of a Drizzle handle for the renumber pass: findMany returns the
 * rows in sortOrder, and each update is recorded instead of written.
 */
function fakeDb(rows: Row[]) {
  const writes: Array<Record<string, unknown>> = [];
  const findMany = async () => [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
  const db = {
    query: { agendaItems: { findMany }, sections: { findMany } },
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          writes.push(values);
        },
      }),
    }),
  };
  return { db: db as unknown as Parameters<typeof renumberSectionItems>[0], writes };
}

describe("renumberSectionItems", () => {
  it("writes nothing when every letter and position is already right", async () => {
    const { db, writes } = fakeDb([
      { id: "a", title: "A. Roll call", sortOrder: 0 },
      { id: "b", title: "B. Minutes", sortOrder: 1 },
      { id: "c", title: "C. Budget", sortOrder: 2 },
    ]);
    const rows = await renumberSectionItems(db, "s1");
    expect(rows.map((r) => r.title)).toEqual(["A. Roll call", "B. Minutes", "C. Budget"]);
    expect(writes).toHaveLength(0);
  });

  it("writes only the renamed row", async () => {
    const { db, writes } = fakeDb([
      { id: "a", title: "A. Roll call", sortOrder: 0 },
      { id: "b", title: "Minutes of October", sortOrder: 1 },
      { id: "c", title: "C. Budget", sortOrder: 2 },
    ]);
    await renumberSectionItems(db, "s1");
    expect(writes).toEqual([{ sortOrder: 1, title: "B. Minutes of October" }]);
  });

  it("still rewrites every row a reorder moves", async () => {
    const { db, writes } = fakeDb([
      { id: "a", title: "A. Roll call", sortOrder: 0 },
      { id: "b", title: "B. Minutes", sortOrder: 1 },
      { id: "c", title: "C. Budget", sortOrder: 2 },
    ]);
    const rows = await renumberSectionItems(db, "s1", ["c", "a", "b"]);
    expect(rows.map((r) => r.title)).toEqual(["A. Budget", "B. Roll call", "C. Minutes"]);
    expect(writes).toHaveLength(3);
  });

  it("closes a gap left by a delete without touching rows above it", async () => {
    const { db, writes } = fakeDb([
      { id: "a", title: "A. Roll call", sortOrder: 0 },
      { id: "c", title: "C. Budget", sortOrder: 2 },
    ]);
    await renumberSectionItems(db, "s1");
    expect(writes).toEqual([{ sortOrder: 1, title: "B. Budget" }]);
  });
});

describe("renumberMeetingSections", () => {
  it("numbers from 1 and skips sections already in place", async () => {
    const { db, writes } = fakeDb([
      { id: "x", title: "1. Opening", sortOrder: 1 },
      { id: "y", title: "Action items", sortOrder: 2 },
    ]);
    const rows = await renumberMeetingSections(db, "m1");
    expect(rows.map((r) => r.title)).toEqual(["1. Opening", "2. Action items"]);
    expect(writes).toEqual([{ sortOrder: 2, title: "2. Action items" }]);
  });
});
