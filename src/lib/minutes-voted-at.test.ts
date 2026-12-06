import { describe, it, expect } from "vitest";
import { hasVoteActivity, resolveVotedAt } from "@/lib/minutes-motion";
import {
  formatRecordedAt,
  isWithinMeetingDay,
  isRecordingPending,
  toTimeInputValue,
  timeInputToInstant,
} from "@/lib/minutes-recorded-time";
import { DEFAULT_TIME_ZONE, isValidTimeZone, resolveTimeZone } from "@/lib/time-zones";

const MEETING_DATE = "2026-09-14";
const NOW = new Date("2026-09-15T01:04:00Z"); // 8:04 PM Sep 14, America/Chicago
const EMPTY = { votes: {}, motionByUserId: null, secondedByUserId: null, motionResult: null };

describe("hasVoteActivity", () => {
  it("is false for an item with nothing recorded", () => {
    expect(hasVoteActivity(EMPTY)).toBe(false);
    expect(hasVoteActivity({})).toBe(false);
  });

  it("is true once anyone is marked or the result is set", () => {
    expect(hasVoteActivity({ ...EMPTY, votes: { "a": "present" } })).toBe(true);
    expect(hasVoteActivity({ ...EMPTY, motionResult: "CARRIED" })).toBe(true);
  });

  // Mover and seconder are picked during discussion, often well before the
  // vote — they must not start the clock.
  it("is false when only the mover or seconder is set", () => {
    expect(hasVoteActivity({ ...EMPTY, motionByUserId: "a" })).toBe(false);
    expect(hasVoteActivity({ ...EMPTY, secondedByUserId: "a" })).toBe(false);
  });
});

describe("resolveVotedAt", () => {
  it("stamps on the first vote-bearing change", () => {
    expect(resolveVotedAt({ ...EMPTY, votedAt: null }, { votes: { a: "present" } }, { meetingDate: MEETING_DATE, now: NOW })).toEqual(NOW);
  });

  // The whole reason this column exists rather than reusing createdAt: a note
  // typed while waiting for quorum must not date the vote.
  it("does NOT stamp when the save carries only notes", () => {
    expect(resolveVotedAt({ ...EMPTY, votedAt: null }, { notes: "<p>Quorum present</p>" }, { meetingDate: MEETING_DATE, now: NOW })).toBeUndefined();
  });

  it("does NOT stamp when the mover and seconder are picked during discussion", () => {
    expect(
      resolveVotedAt({ ...EMPTY, votedAt: null }, { motionByUserId: "a", secondedByUserId: "b" }, { meetingDate: MEETING_DATE, now: NOW })
    ).toBeUndefined();
  });

  it("stamps when the result is set on a motion that already has a mover", () => {
    expect(
      resolveVotedAt({ ...EMPTY, motionByUserId: "a", votedAt: null }, { motionResult: "CARRIED" }, { meetingDate: MEETING_DATE, now: NOW })
    ).toEqual(NOW);
  });

  it("does NOT stamp when the save carries only the motion's wording", () => {
    expect(resolveVotedAt({ ...EMPTY, votedAt: null }, { motionText: "Move to approve." }, { meetingDate: MEETING_DATE, now: NOW })).toBeUndefined();
  });

  it("leaves an existing time alone when notes are edited later", () => {
    const stamped = new Date("2026-09-15T01:04:00Z");
    expect(
      resolveVotedAt({ ...EMPTY, votes: { a: "present" }, votedAt: stamped }, { notes: "<p>edited</p>" }, { meetingDate: MEETING_DATE, now: NOW })
    ).toBeUndefined();
  });

  it("leaves an existing time alone when more votes are added", () => {
    const stamped = new Date("2026-09-15T01:04:00Z");
    const later = new Date("2026-09-15T01:40:00Z");
    expect(
      resolveVotedAt(
        { ...EMPTY, votes: { a: "present" }, votedAt: stamped },
        { votes: { a: "present", b: "absent" } }, { meetingDate: MEETING_DATE, now: later })
    ).toBeUndefined();
  });

  it("clears back to null when every mark is wiped, so a retake re-stamps", () => {
    const stamped = new Date("2026-09-15T01:04:00Z");
    expect(
      resolveVotedAt({ ...EMPTY, votes: { a: "present" }, votedAt: stamped }, { votes: {} }, { meetingDate: MEETING_DATE, now: NOW })
    ).toBeNull();
  });

  it("stamps on insert when the very first save carries a vote", () => {
    expect(resolveVotedAt({ votedAt: null }, { votes: { a: "yes" } }, { meetingDate: MEETING_DATE, now: NOW })).toEqual(NOW);
  });

  it("stamps nothing on insert when the very first save is only notes", () => {
    expect(resolveVotedAt({ votedAt: null }, { notes: "<p>hi</p>" }, { meetingDate: MEETING_DATE, now: NOW })).toBeUndefined();
  });

  // A hand-typed correction has to beat the auto-stamp outright — the times
  // most worth correcting are exactly the ones the stamp got wrong.
  it("takes a hand-corrected time over anything it would have stamped", () => {
    const corrected = new Date("2026-09-15T00:38:00Z");
    expect(resolveVotedAt({ votedAt: null }, { votes: { a: "yes" }, votedAt: corrected }, { meetingDate: MEETING_DATE, now: NOW })).toEqual(corrected);
  });

  it("lets a correction overwrite a time already stamped", () => {
    const corrected = new Date("2026-09-15T00:38:00Z");
    const stamped = new Date("2026-09-15T14:12:00Z");
    expect(
      resolveVotedAt({ ...EMPTY, votes: { a: "yes" }, votedAt: stamped }, { votedAt: corrected }, { meetingDate: MEETING_DATE, now: NOW })
    ).toEqual(corrected);
  });

  // The board sits past midnight often enough that a strict same-date test
  // would silently drop the times on the last motions of the night.
  it("still stamps a vote taken just after midnight", () => {
    const quarterPast = new Date("2026-09-15T05:15:00Z"); // 12:15 AM Sep 15 CDT
    expect(resolveVotedAt({ votedAt: null }, { votes: { a: "yes" } }, { meetingDate: MEETING_DATE, now: quarterPast })).toEqual(
      quarterPast
    );
  });

  // The point of the gate: the clock reading when she tidies up the next
  // morning is not evidence of when the board voted, so nothing is written.
  it("stamps nothing when a forgotten motion is ticked the next morning", () => {
    const nextMorning = new Date("2026-09-15T14:12:00Z"); // 9:12 AM Sep 15
    expect(
      resolveVotedAt({ votedAt: null }, { votes: { a: "yes" } }, { meetingDate: MEETING_DATE, now: nextMorning })
    ).toBeUndefined();
  });

  it("stamps nothing when a meeting is prepared days early", () => {
    const daysBefore = new Date("2026-09-10T20:00:00Z");
    expect(
      resolveVotedAt({ votedAt: null }, { votes: { a: "present" } }, { meetingDate: MEETING_DATE, now: daysBefore })
    ).toBeUndefined();
  });

  // Off-day she can still say what the time was; that is a person asserting
  // it rather than the system guessing.
  it("still accepts a hand-typed time on a later day", () => {
    const corrected = new Date("2026-09-15T00:38:00Z");
    const nextMorning = new Date("2026-09-15T14:12:00Z");
    expect(
      resolveVotedAt({ votedAt: null }, { votedAt: corrected }, { meetingDate: MEETING_DATE, now: nextMorning })
    ).toEqual(corrected);
  });

  it("still clears a stale time on a later day", () => {
    const nextMorning = new Date("2026-09-15T14:12:00Z");
    const stamped = new Date("2026-09-14T23:04:00Z");
    expect(
      resolveVotedAt({ ...EMPTY, votes: {}, votedAt: stamped }, { votes: {} }, { meetingDate: MEETING_DATE, now: nextMorning })
    ).toBeNull();
  });

  it("lets a correction clear the time", () => {
    const stamped = new Date("2026-09-15T14:12:00Z");
    expect(
      resolveVotedAt({ ...EMPTY, votes: { a: "yes" }, votedAt: stamped }, { votedAt: null }, { meetingDate: MEETING_DATE, now: NOW })
    ).toBeNull();
  });
});

describe("toTimeInputValue", () => {
  it("gives the time field 24-hour digits in the district's timezone", () => {
    expect(toTimeInputValue("2026-09-15T01:04:00Z")).toBe("20:04");
  });

  it("is empty when nothing was voted", () => {
    expect(toTimeInputValue(null)).toBe("");
    expect(toTimeInputValue("not-a-date")).toBe("");
  });
});

describe("timeInputToInstant", () => {
  it("reads a typed time as wall-clock on the meeting's own date", () => {
    expect(timeInputToInstant("18:04", "2026-09-14")?.toISOString()).toBe("2026-09-14T23:04:00.000Z");
  });

  it("handles midnight and noon without flipping AM/PM", () => {
    expect(timeInputToInstant("00:30", "2026-09-14")?.toISOString()).toBe("2026-09-14T05:30:00.000Z");
    expect(timeInputToInstant("12:30", "2026-09-14")?.toISOString()).toBe("2026-09-14T17:30:00.000Z");
  });

  // Central time is CST in January, CDT in September — the offset must come
  // from the meeting's own date, not from today.
  it("uses the offset in effect on the meeting date, not a fixed one", () => {
    expect(timeInputToInstant("18:04", "2026-01-14")?.toISOString()).toBe("2026-01-15T00:04:00.000Z");
  });

  // The whole point of correcting a stray time: it comes back to the right day.
  it("round-trips a correction back onto the meeting date", () => {
    const at = timeInputToInstant("19:38", "2026-09-14");
    expect(formatRecordedAt(at, "2026-09-14")).toEqual({ text: "7:38 PM", offMeetingDay: false });
  });

  it("rejects junk rather than storing a wrong time", () => {
    expect(timeInputToInstant("", "2026-09-14")).toBeNull();
    expect(timeInputToInstant("25:00", "2026-09-14")).toBeNull();
    expect(timeInputToInstant("18:75", "2026-09-14")).toBeNull();
    expect(timeInputToInstant("6pm", "2026-09-14")).toBeNull();
    expect(timeInputToInstant("18:04", null)).toBeNull();
  });
});

describe("formatRecordedAt", () => {
  it("renders hour and minute only, in the district's timezone", () => {
    const r = formatRecordedAt("2026-09-15T01:04:00Z", "2026-09-14");
    expect(r).toEqual({ text: "8:04 PM", offMeetingDay: false });
  });

  it("returns null when nothing was voted", () => {
    expect(formatRecordedAt(null, "2026-09-14")).toBeNull();
    expect(formatRecordedAt(undefined, "2026-09-14")).toBeNull();
  });

  // A motion first ticked the next morning must not read as 9:12 PM on the
  // night of the meeting.
  it("carries the date and flags a time recorded off the meeting day", () => {
    const r = formatRecordedAt("2026-09-15T14:12:00Z", "2026-09-14");
    expect(r?.offMeetingDay).toBe(true);
    expect(r?.text).toBe("Sep 15, 9:12 AM");
  });

  it("treats an unknown meeting date as off-day rather than guessing", () => {
    expect(formatRecordedAt("2026-09-15T01:04:00Z", null)?.offMeetingDay).toBe(true);
  });

  it("ignores an unparseable timestamp", () => {
    expect(formatRecordedAt("not-a-date", "2026-09-14")).toBeNull();
  });
});

describe("isWithinMeetingDay", () => {
  it("covers the meeting's own calendar day", () => {
    expect(isWithinMeetingDay(new Date("2026-09-14T13:00:00Z"), MEETING_DATE)).toBe(true);
    expect(isWithinMeetingDay(new Date("2026-09-15T01:04:00Z"), MEETING_DATE)).toBe(true);
  });

  it("extends past midnight for a meeting that runs long", () => {
    expect(isWithinMeetingDay(new Date("2026-09-15T05:15:00Z"), MEETING_DATE)).toBe(true);
  });

  it("has ended by the next working morning", () => {
    expect(isWithinMeetingDay(new Date("2026-09-15T14:12:00Z"), MEETING_DATE)).toBe(false);
  });

  it("excludes the days before the meeting", () => {
    expect(isWithinMeetingDay(new Date("2026-09-13T23:00:00Z"), MEETING_DATE)).toBe(false);
  });

  it("is false with no meeting date to compare against", () => {
    expect(isWithinMeetingDay(new Date(), null)).toBe(false);
  });
});

describe("a district outside Central time", () => {
  const EASTERN = "America/New_York";
  const PACIFIC = "America/Los_Angeles";

  it("reads the same instant as a different wall clock", () => {
    const at = "2026-09-15T01:04:00Z";
    expect(formatRecordedAt(at, MEETING_DATE, EASTERN)?.text).toBe("9:04 PM");
    expect(formatRecordedAt(at, MEETING_DATE, DEFAULT_TIME_ZONE)?.text).toBe("8:04 PM");
    expect(formatRecordedAt(at, MEETING_DATE, PACIFIC)?.text).toBe("6:04 PM");
  });

  it("moves the meeting-day window with the zone", () => {
    // 10:30 PM Pacific on the 14th is 1:30 AM Eastern on the 15th — inside the
    // meeting day for a Pacific district, past it for an Eastern one only
    // because Eastern's grace window still covers 1:30 AM.
    const lateWest = new Date("2026-09-15T05:30:00Z");
    expect(isWithinMeetingDay(lateWest, MEETING_DATE, PACIFIC)).toBe(true);
    expect(isWithinMeetingDay(lateWest, MEETING_DATE, EASTERN)).toBe(true);
    // 8:00 AM Eastern the next day is past that district's grace, and still
    // inside a Pacific district's window — it is only 5:00 AM there.
    const nextMorningEast = new Date("2026-09-15T12:00:00Z");
    expect(isWithinMeetingDay(nextMorningEast, MEETING_DATE, EASTERN)).toBe(false);
    expect(isWithinMeetingDay(nextMorningEast, MEETING_DATE, PACIFIC)).toBe(true);
  });

  it("round-trips a typed correction in the district's own zone", () => {
    const at = timeInputToInstant("19:38", MEETING_DATE, EASTERN);
    expect(at?.toISOString()).toBe("2026-09-14T23:38:00.000Z");
    expect(formatRecordedAt(at, MEETING_DATE, EASTERN)?.text).toBe("7:38 PM");
    expect(toTimeInputValue(at, EASTERN)).toBe("19:38");
  });

  it("gates the stamp on the district's clock, not the server's", () => {
    // 11:30 PM Pacific on meeting night. In Central that is already 1:30 AM
    // the next day, but both are inside their own meeting-day window.
    const lateWest = new Date("2026-09-15T06:30:00Z");
    expect(
      resolveVotedAt({ votedAt: null }, { votes: { a: "yes" } }, {
        meetingDate: MEETING_DATE,
        timeZone: PACIFIC,
        now: lateWest,
      })
    ).toEqual(lateWest);
  });
});

describe("resolveTimeZone", () => {
  it("falls back to Central for a district that never chose", () => {
    expect(resolveTimeZone(null)).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone("")).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone("   ")).toBe(DEFAULT_TIME_ZONE);
  });

  it("keeps a zone the runtime understands", () => {
    expect(resolveTimeZone("America/New_York")).toBe("America/New_York");
  });

  // A stored zone this runtime cannot format would otherwise throw on every
  // recorded time the district renders.
  it("falls back rather than throwing on a zone it cannot format", () => {
    expect(resolveTimeZone("Mars/Olympus_Mons")).toBe(DEFAULT_TIME_ZONE);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
  });
});

describe("isRecordingPending", () => {
  const DURING = new Date("2026-09-15T01:04:00Z"); // 8:04 PM on the meeting day
  const base = {
    stored: null,
    hasVotes: true,
    saveFailed: false,
    meetingDate: MEETING_DATE,
    now: DURING,
  };

  it("spins between the first mark and the time coming back", () => {
    expect(isRecordingPending(base)).toBe(true);
  });

  it("stops as soon as the time arrives", () => {
    expect(isRecordingPending({ ...base, stored: "2026-09-14T23:04:00Z" })).toBe(false);
  });

  it("does not spin for an item nobody has voted on", () => {
    expect(isRecordingPending({ ...base, hasVotes: false })).toBe(false);
  });

  // A spinner that never resolves is worse than no spinner, so each way the
  // stamp can legitimately never arrive has to stop it.
  it("does not spin when the save failed", () => {
    expect(isRecordingPending({ ...base, saveFailed: true })).toBe(false);
  });

  it("does not spin during next-morning review, when nothing will be stamped", () => {
    const nextMorning = new Date("2026-09-15T14:12:00Z");
    expect(isRecordingPending({ ...base, now: nextMorning })).toBe(false);
  });

  it("does not spin on an old meeting reopened months later", () => {
    const muchLater = new Date("2026-12-02T18:00:00Z");
    expect(isRecordingPending({ ...base, now: muchLater })).toBe(false);
  });

  it("follows the district's own clock", () => {
    // 11:30 PM Pacific on meeting night — past midnight Central, but this
    // district is still in its meeting day.
    const lateWest = new Date("2026-09-15T06:30:00Z");
    expect(isRecordingPending({ ...base, now: lateWest, timeZone: "America/Los_Angeles" })).toBe(true);
  });
});
