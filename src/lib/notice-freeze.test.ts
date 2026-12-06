import { describe, expect, it } from "vitest";
import { NOTICE_FIELDS, NOTICE_FREEZE_SUMMARY } from "./notice-freeze";

/**
 * The banner is the only place a secretary learns what a posted agenda still
 * accepts, so a field that joins `NOTICE_FIELDS` without joining the sentences
 * turns the editor into a liar: the control is dead and nothing says why.
 *
 * Each frozen column is claimed here by a phrase the banner must contain. When
 * this fails, the fix is a sentence in `NOTICE_FREEZE_SUMMARY`, not a looser
 * keyword.
 */
const CLAIMED_BY: Record<"meeting" | "item", Record<string, string[]>> = {
  // The meeting editor's banner speaks for the whole agenda — every table.
  meeting: {
    "meeting.title": ["meeting title"],
    "meeting.date": ["date"],
    "meeting.time": ["time"],
    "meeting.location": ["location"],
    "meeting.type": ["type"],
    "section.title": ["titles"],
    "section.sortOrder": ["reorder"],
    "section.isPrivate": ["private"],
    "item.title": ["titles"],
    "item.sortOrder": ["reorder"],
    "item.isPrivate": ["private"],
  },
  // The item editor's banner speaks for one item.
  item: {
    "item.title": ["item title"],
    "item.sortOrder": ["position"],
    "item.isPrivate": ["privacy"],
  },
};

describe("the banner accounts for every frozen field", () => {
  for (const scope of ["meeting", "item"] as const) {
    const haystack = NOTICE_FREEZE_SUMMARY[scope].locked.join(" | ").toLowerCase();

    it(`covers each column the API freezes, on the ${scope} banner`, () => {
      const covered = Object.keys(CLAIMED_BY[scope]);
      const frozen = (
        scope === "item"
          ? (["item"] as const)
          : (["meeting", "section", "item"] as const)
      ).flatMap((table) => NOTICE_FIELDS[table].map((f) => `${table}.${f}`));

      expect(new Set(covered)).toEqual(new Set(frozen));
      for (const [column, phrases] of Object.entries(CLAIMED_BY[scope])) {
        expect(
          phrases.some((phrase) => haystack.includes(phrase)),
          `${column} is frozen but the ${scope} banner never mentions it`
        ).toBe(true);
      }
    });
  }
});

describe("the two lists stay opposites", () => {
  it("never calls the same thing locked and editable", () => {
    for (const scope of ["meeting", "item"] as const) {
      const { locked, editable } = NOTICE_FREEZE_SUMMARY[scope];
      expect(locked.length).toBeGreaterThan(0);
      expect(editable.length).toBeGreaterThan(0);
      expect(locked.filter((l) => (editable as readonly string[]).includes(l))).toEqual([]);
    }
  });
});
