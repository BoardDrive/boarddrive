import { describe, expect, it } from "vitest";

import { summarizeBoardVisits, type BoardVisitRow } from "./board-visits";

const PUBLISHED = "2026-08-14T15:00:00Z";

function row(over: Partial<BoardVisitRow> & { userId: string }): BoardVisitRow {
  return {
    name: `Member ${over.userId}`,
    email: `${over.userId}@example.com`,
    role: "BOARD_MEMBER",
    lastLoginAt: null,
    lastSeenAt: null,
    ...over,
  };
}

describe("summarizeBoardVisits", () => {
  it("counts a member who signed in after publication", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: "2026-08-18T02:42:00Z" })],
      PUBLISHED
    );
    expect(s.visited).toBe(1);
    expect(s.total).toBe(1);
    expect(s.members[0].sincePublished).toBe(true);
  });

  it("does not count a sign-in from before publication", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: "2026-08-10T02:42:00Z" })],
      PUBLISHED
    );
    expect(s.visited).toBe(0);
    expect(s.members[0].sincePublished).toBe(false);
  });

  it("counts activity from a member who never signed in again", () => {
    // The iPad case: signed in months ago, session never expired, so
    // login_history has nothing recent and only lastSeenAt shows the visit.
    const s = summarizeBoardVisits(
      [
        row({
          userId: "a",
          lastLoginAt: "2026-02-01T00:00:00Z",
          lastSeenAt: "2026-08-19T18:00:00Z",
        }),
      ],
      PUBLISHED
    );
    expect(s.visited).toBe(1);
    expect(s.members[0].lastVisitAt).toBe("2026-08-19T18:00:00.000Z");
  });

  it("reports the later of the two timestamps", () => {
    const s = summarizeBoardVisits(
      [
        row({
          userId: "a",
          lastLoginAt: "2026-08-19T20:00:00Z",
          lastSeenAt: "2026-08-18T09:00:00Z",
        }),
      ],
      PUBLISHED
    );
    expect(s.members[0].lastVisitAt).toBe("2026-08-19T20:00:00.000Z");
  });

  it("treats a member who has never been in as absent, not as an error", () => {
    const s = summarizeBoardVisits([row({ userId: "a" })], PUBLISHED);
    expect(s.visited).toBe(0);
    expect(s.members[0].lastVisitAt).toBeNull();
  });

  it("counts nobody when the meeting has never been published", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: "2026-08-18T02:42:00Z" })],
      null
    );
    expect(s.visited).toBe(0);
    expect(s.publishedAt).toBeNull();
    expect(s.members[0].sincePublished).toBe(false);
  });

  it("counts a visit landing exactly on the publish moment", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: PUBLISHED })],
      PUBLISHED
    );
    expect(s.visited).toBe(1);
  });

  it("puts visitors first, then the longest-absent last", () => {
    const s = summarizeBoardVisits(
      [
        row({ userId: "never", name: "Never Been" }),
        row({ userId: "old", name: "Long Ago", lastLoginAt: "2026-07-01T00:00:00Z" }),
        row({ userId: "recent", name: "Just Now", lastLoginAt: "2026-08-19T00:00:00Z" }),
        row({ userId: "mid", name: "Yesterday", lastLoginAt: "2026-08-16T00:00:00Z" }),
      ],
      PUBLISHED
    );
    expect(s.members.map((m) => m.name)).toEqual([
      "Just Now",
      "Yesterday",
      "Long Ago",
      "Never Been",
    ]);
    expect(s.visited).toBe(2);
  });

  it("accepts Date objects as readily as ISO strings", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: new Date("2026-08-18T02:42:00Z") })],
      new Date(PUBLISHED)
    );
    expect(s.visited).toBe(1);
  });

  it("ignores an unparseable timestamp rather than counting it", () => {
    const s = summarizeBoardVisits(
      [row({ userId: "a", lastLoginAt: "not a date" })],
      PUBLISHED
    );
    expect(s.visited).toBe(0);
    expect(s.members[0].lastVisitAt).toBeNull();
  });

  it("summarises an empty board without dividing by zero", () => {
    const s = summarizeBoardVisits([], PUBLISHED);
    expect(s).toMatchObject({ visited: 0, total: 0, members: [] });
  });
});
