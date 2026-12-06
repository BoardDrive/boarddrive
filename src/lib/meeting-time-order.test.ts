import { describe, expect, it } from "vitest";
import { compareMeetingsChronologically, meetingTimeMinutes } from "./meeting-time-order";

describe("meetingTimeMinutes", () => {
  it.each([
    ["12:00 AM", 0],
    ["9:00 AM", 540],
    ["10:30 am", 630],
    ["12:00 PM", 720],
    ["7:00 PM", 1140],
    ["7:00PM", 1140],
    ["7:00 p.m.", 1140],
    ["19:00", 1140],
    ["00:15", 15],
  ])("%s → %i", (time, minutes) => {
    expect(meetingTimeMinutes(time)).toBe(minutes);
  });

  it("returns null for a time it cannot read", () => {
    expect(meetingTimeMinutes("TBD")).toBeNull();
    expect(meetingTimeMinutes("")).toBeNull();
    expect(meetingTimeMinutes(undefined)).toBeNull();
  });
});

describe("compareMeetingsChronologically", () => {
  const sameDay = [
    { id: "evening", date: "2026-11-10", time: "7:00 PM" },
    { id: "tbd", date: "2026-11-10", time: "TBD" },
    { id: "morning", date: "2026-11-10", time: "9:00 AM" },
    { id: "late-morning", date: "2026-11-10", time: "10:00 AM" },
  ];

  it("orders same-day meetings by time, not insertion order", () => {
    const ids = [...sameDay].sort((a, b) => compareMeetingsChronologically(a, b)).map((m) => m.id);
    expect(ids).toEqual(["morning", "late-morning", "evening", "tbd"]);
  });

  it("reverses time in a newest-first list, keeping unparseable last", () => {
    const ids = [...sameDay]
      .sort((a, b) => compareMeetingsChronologically(a, b, "desc"))
      .map((m) => m.id);
    expect(ids).toEqual(["evening", "late-morning", "morning", "tbd"]);
  });

  it("still orders by date first", () => {
    const a = { date: "2026-11-09", time: "11:00 PM" };
    const b = { date: "2026-11-10", time: "1:00 AM" };
    expect(compareMeetingsChronologically(a, b)).toBeLessThan(0);
  });
});
