import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_MINUTES_STATUS,
  formatMinutesStamp,
  hasMinutesContent,
} from "@/lib/minutes-status";

/**
 * hasMinutesContent() decides which items count toward "12 of 40 items" in the
 * Tools menu and where the "resume here" link lands (minutes-status-query.ts),
 * and whether the meeting guide shows minutes as captured. A wrong answer
 * either parks the link on an item already minuted or skips one still empty.
 */
describe("hasMinutesContent", () => {
  it("is false for a row with nothing in it", () => {
    expect(hasMinutesContent({})).toBe(false);
    expect(
      hasMinutesContent({
        notes: null,
        motionText: null,
        motionByUserId: null,
        secondedByUserId: null,
        votes: null,
        motionResult: null,
      })
    ).toBe(false);
  });

  it("treats the rich-text editor's empty markup as empty", () => {
    expect(hasMinutesContent({ notes: "<p></p>" })).toBe(false);
    expect(hasMinutesContent({ notes: "<p>  </p><p><br></p>" })).toBe(false);
    expect(hasMinutesContent({ notes: "   " })).toBe(false);
  });

  it("counts notes with text in them", () => {
    expect(hasMinutesContent({ notes: "<p>Discussion followed.</p>" })).toBe(true);
    expect(hasMinutesContent({ notes: "Plain text note" })).toBe(true);
  });

  it("counts a motion's text but not whitespace", () => {
    expect(hasMinutesContent({ motionText: "Move to approve." })).toBe(true);
    expect(hasMinutesContent({ motionText: "  \n " })).toBe(false);
  });

  it("counts a mover or a seconder on their own", () => {
    expect(hasMinutesContent({ motionByUserId: "user-a" })).toBe(true);
    expect(hasMinutesContent({ secondedByUserId: "user-b" })).toBe(true);
  });

  it("counts a recorded motion result", () => {
    expect(hasMinutesContent({ motionResult: "PASSED" })).toBe(true);
    expect(hasMinutesContent({ motionResult: "" })).toBe(false);
  });

  it("counts a roll-call item minuted by its attendance grid alone", () => {
    expect(hasMinutesContent({ notes: "<p></p>", votes: { "user-a": "PRESENT" } })).toBe(
      true
    );
  });

  it("does not count an empty or non-object votes value", () => {
    expect(hasMinutesContent({ votes: {} })).toBe(false);
    expect(hasMinutesContent({ votes: null })).toBe(false);
    expect(hasMinutesContent({ votes: "yes" })).toBe(false);
    expect(hasMinutesContent({ votes: 3 })).toBe(false);
  });
});

describe("formatMinutesStamp", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Midday UTC keeps the calendar day the same in any zone the suite runs in.
  it("drops the year for a date in the current year", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-19T12:00:00Z"));
    expect(formatMinutesStamp("2026-08-05T12:00:00Z")).toBe("Aug 5");
  });

  it("shows the year for a date in another year", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-19T12:00:00Z"));
    expect(formatMinutesStamp("2025-08-05T12:00:00Z")).toBe("Aug 5, 2025");
  });

  it("returns null when there is nothing to show", () => {
    expect(formatMinutesStamp(null)).toBeNull();
    expect(formatMinutesStamp("")).toBeNull();
    expect(formatMinutesStamp("not-a-date")).toBeNull();
  });
});

describe("EMPTY_MINUTES_STATUS", () => {
  it("starts a meeting with nothing captured, generated, approved or finished", () => {
    expect(EMPTY_MINUTES_STATUS.notes.withContent).toBe(0);
    expect(EMPTY_MINUTES_STATUS.notes.total).toBe(0);
    expect(EMPTY_MINUTES_STATUS.notes.resumeItemId).toBeNull();
    expect(EMPTY_MINUTES_STATUS.ai.state).toBe("none");
    expect(EMPTY_MINUTES_STATUS.approved.fileId).toBeNull();
    expect(EMPTY_MINUTES_STATUS.finish.doneAt).toBeNull();
    expect(EMPTY_MINUTES_STATUS.laterMeetingDate).toBeNull();
  });
});
