import { describe, expect, it } from "vitest";
import {
  compareMinutesDates,
  formatMinutesDate,
  normalizeDateString,
} from "./minutes-date";

describe("normalizeDateString", () => {
  it("passes ISO through", () => {
    expect(normalizeDateString("2025-12-10")).toBe("2025-12-10");
  });

  it("reads the forms a cover page actually uses", () => {
    expect(normalizeDateString("December 10, 2025")).toBe("2025-12-10");
    expect(normalizeDateString("Dec. 10, 2025")).toBe("2025-12-10");
    expect(normalizeDateString("December 10 2025")).toBe("2025-12-10");
    expect(normalizeDateString("Sept 1, 2025")).toBe("2025-09-01");
    expect(normalizeDateString("10 December 2025")).toBe("2025-12-10");
    expect(normalizeDateString("12/10/2025")).toBe("2025-12-10");
    expect(normalizeDateString("12/10/25")).toBe("2025-12-10");
    expect(normalizeDateString("  December   10,  2025 ")).toBe("2025-12-10");
  });

  it("rejects days that do not exist", () => {
    // A model that hallucinates a date must not have it accepted as evidence.
    expect(normalizeDateString("2025-02-30")).toBeNull();
    expect(normalizeDateString("2025-13-01")).toBeNull();
    expect(normalizeDateString("Feb 30, 2025")).toBeNull();
  });

  it("returns null for anything that is not one calendar date", () => {
    for (const value of [null, undefined, "", "   ", "unknown", "December 2025", "not a date"]) {
      expect(normalizeDateString(value)).toBeNull();
    }
  });
});

describe("compareMinutesDates", () => {
  it("matches the same day written differently", () => {
    expect(compareMinutesDates("December 10, 2025", "2025-12-10")).toBe("match");
  });

  it("flags the approval date filed under the wrong meeting", () => {
    // The whole reason this exists: December 10 minutes approved on the 25th.
    expect(compareMinutesDates("2025-12-10", "2025-12-25")).toBe("mismatch");
  });

  it("says unknown rather than mismatch when nothing was read", () => {
    // An unreadable scan is not evidence of the wrong meeting, and calling it
    // one teaches secretaries to click past the warning.
    expect(compareMinutesDates(null, "2025-12-25")).toBe("unknown");
    expect(compareMinutesDates("sometime in December", "2025-12-25")).toBe("unknown");
    expect(compareMinutesDates("2025-12-25", "")).toBe("unknown");
  });
});

describe("formatMinutesDate", () => {
  it("formats without UTC drift", () => {
    // new Date("2025-12-10") is midnight UTC and prints as the 9th west of it.
    expect(formatMinutesDate("2025-12-10")).toBe("December 10, 2025");
  });

  it("hands back anything it cannot parse", () => {
    expect(formatMinutesDate("whenever")).toBe("whenever");
    expect(formatMinutesDate(null)).toBe("");
  });
});
