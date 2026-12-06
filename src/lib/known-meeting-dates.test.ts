import { beforeEach, describe, expect, it } from "vitest";
import {
  knownMeetingDate,
  rememberMeetingDate,
  resetKnownMeetingDates,
} from "./known-meeting-dates";

describe("known meeting dates", () => {
  beforeEach(resetKnownMeetingDates);

  it("answers null for a meeting nothing has loaded yet", () => {
    // The nav falls back to /api/meetings/[id]?fields=date on this answer, so
    // a false positive would bucket the shortcut on a date nobody supplied.
    expect(knownMeetingDate("m1")).toBeNull();
  });

  it("hands back a date a payload carried", () => {
    rememberMeetingDate("m1", "2026-09-15");
    expect(knownMeetingDate("m1")).toBe("2026-09-15");
  });

  it("takes the newest answer for a meeting whose date was edited", () => {
    rememberMeetingDate("m1", "2026-09-15");
    rememberMeetingDate("m1", "2026-10-01");
    expect(knownMeetingDate("m1")).toBe("2026-10-01");
  });

  it("ignores a missing date rather than recording an empty one", () => {
    rememberMeetingDate("m1", "2026-09-15");
    rememberMeetingDate("m1", undefined);
    rememberMeetingDate("m1", null);
    expect(knownMeetingDate("m1")).toBe("2026-09-15");
  });
});
