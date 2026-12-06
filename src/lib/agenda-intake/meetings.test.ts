import { describe, expect, it } from "vitest";
import { clockMinutes, resolveMeeting } from "./meetings";

const meetings = [
  { id: "m1", date: "2026-10-13", time: "5:30 PM", title: "Budget Work Session" },
  { id: "m2", date: "2026-10-13", time: "7:00 PM", title: "Regular Board Meeting" },
  { id: "m3", date: "2026-11-10", time: "7:00 PM", title: "Regular Board Meeting" },
  { id: "m4", date: "2026-11-24", time: "7:00 PM", title: "Special Meeting" },
];

const idOf = (r: ReturnType<typeof resolveMeeting<(typeof meetings)[number]>>) =>
  r.kind === "found" ? r.meeting.id : `${r.kind}:${r.date}`;

describe("resolveMeeting", () => {
  it("takes the soonest open meeting when the sender named none", () => {
    const r = resolveMeeting(meetings, {});
    expect(idOf(r)).toBe("m1");
    expect(r).toMatchObject({ usedFallback: false });
  });

  it("takes the meeting on a named date", () => {
    expect(idOf(resolveMeeting(meetings, { date: "2026-11-10" }))).toBe("m3");
  });

  it("separates two meetings on one day by title", () => {
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13", hint: "budget work session" }))).toBe("m1");
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13", hint: "the regular meeting" }))).toBe("m2");
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13", hint: "Regular Board Meeting" }))).toBe("m2");
  });

  it("refuses a shared date it cannot split, instead of taking the earlier meeting", () => {
    // The reported bug: the model gave the date, the title went nowhere, and
    // the item landed on the work session with a clean confirmation.
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13" }))).toBe("ambiguous:2026-10-13");
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13", hint: "something else entirely" }))).toBe(
      "ambiguous:2026-10-13"
    );
    const r = resolveMeeting(meetings, { date: "2026-10-13" });
    expect(r.kind === "ambiguous" && r.meetings.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("ignores the date words in a hint but keeps the rest, \"meeting\" included", () => {
    // Only one of the two is called a meeting, so "meeting" decides it.
    expect(idOf(resolveMeeting(meetings, { date: "2026-10-13", hint: "the October 13 meeting" }))).toBe("m2");
    const pair = [
      { id: "bm", date: "2026-10-13", time: "6:00 PM", title: "Board Meeting" },
      { id: "bw", date: "2026-10-13", time: "7:00 PM", title: "Board Workshop" },
    ];
    const pick = (hint: string) => {
      const r = resolveMeeting(pair, { date: "2026-10-13", hint });
      return r.kind === "found" ? r.meeting.id : r.kind;
    };
    expect(pick("the board meeting")).toBe("bm");
    expect(pick("Tuesday's workshop")).toBe("bw");
    // Both titles say "Meeting" and the date words say nothing: still refused.
    const both = [
      { id: "r", date: "2026-10-13", time: "6:00 PM", title: "Regular Meeting" },
      { id: "s", date: "2026-10-13", time: "7:00 PM", title: "Special Meeting" },
    ];
    const r = resolveMeeting(both, { date: "2026-10-13", hint: "the October 13 meeting" });
    expect(r.kind).toBe("ambiguous");
  });

  it("prefers a title given word for word over a looser match", () => {
    const pair = [
      { id: "s", date: "2026-10-13", time: "6:00 PM", title: "Special Meeting" },
      { id: "sb", date: "2026-10-13", time: "7:00 PM", title: "Special Board Meeting" },
    ];
    const r = resolveMeeting(pair, { date: "2026-10-13", hint: "Special Meeting" });
    expect(r.kind === "found" && r.meeting.id).toBe("s");
  });

  it("splits two same-titled meetings on one day by time", () => {
    const twin = [
      { id: "a", date: "2026-10-13", time: "5:30 PM", title: "Regular Board Meeting" },
      { id: "b", date: "2026-10-13", time: "7:00 PM", title: "Regular Board Meeting" },
    ];
    const pick = (hint: string) => {
      const r = resolveMeeting(twin, { date: "2026-10-13", hint });
      return r.kind === "found" ? r.meeting.id : r.kind;
    };
    expect(pick("the 7pm meeting")).toBe("b");
    expect(pick("5:30 p.m. session")).toBe("a");
    expect(pick("19:00")).toBe("b");
    expect(pick("the regular meeting")).toBe("ambiguous");
  });

  it("rejects a named date that no open meeting has, rather than using another meeting", () => {
    // The point of the rule: "put it on the May 12 agenda" must not become
    // "put it on the next agenda" just because May 12 is published or absent.
    expect(idOf(resolveMeeting(meetings, { date: "2026-05-12" }))).toBe("not_found:2026-05-12");
    expect(idOf(resolveMeeting(meetings, { date: "2026-05-12", hint: "special meeting" }))).toBe(
      "not_found:2026-05-12"
    );
  });

  it("reads a title with no date", () => {
    const r = resolveMeeting(meetings, { hint: "the special meeting" });
    expect(idOf(r)).toBe("m4");
    expect(r).toMatchObject({ usedFallback: false });
  });

  it("falls back to the soonest, and says so, for a title it cannot place", () => {
    const r = resolveMeeting(meetings, { hint: "the retirement dinner" });
    expect(idOf(r)).toBe("m1");
    expect(r).toMatchObject({ usedFallback: true });
  });

  it("does not guess between two equally good titles", () => {
    // "Regular Board Meeting" matches m1 and m3 — ambiguous, so the soonest
    // with the fallback flag, not an arbitrary pick presented as a match.
    const r = resolveMeeting(meetings, { hint: "regular board meeting" });
    expect(idOf(r)).toBe("m1");
    expect(r).toMatchObject({ usedFallback: true });
  });

  it("treats a blank hint as no hint", () => {
    const r = resolveMeeting(meetings, { hint: "   " });
    expect(idOf(r)).toBe("m1");
    expect(r).toMatchObject({ usedFallback: false });
  });
});

describe("clockMinutes", () => {
  it("reads the ways a meeting time is written", () => {
    expect(clockMinutes("7:00 PM")).toBe(19 * 60);
    expect(clockMinutes("7pm")).toBe(19 * 60);
    expect(clockMinutes("5:30 p.m.")).toBe(17 * 60 + 30);
    expect(clockMinutes("12 am")).toBe(0);
    expect(clockMinutes("12:15 PM")).toBe(12 * 60 + 15);
    expect(clockMinutes("18:30")).toBe(18 * 60 + 30);
  });

  it("does not read a date or a bare number as a time", () => {
    expect(clockMinutes("the October 13 meeting")).toBeNull();
    expect(clockMinutes("item 4")).toBeNull();
    expect(clockMinutes("10/13")).toBeNull();
    expect(clockMinutes(null)).toBeNull();
  });
});
