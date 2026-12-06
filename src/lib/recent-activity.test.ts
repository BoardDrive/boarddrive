import { describe, expect, it } from "vitest";

import {
  nameInitials,
  parseHiddenActiveUserEmails,
  previousCalendarDay,
  isYesterdayOrToday,
  selectRecentActiveUsers,
  splitActiveAvatars,
  type RecentActivityRow,
} from "./recent-activity";

const TZ = "America/Chicago";
// Monday 14 Sep 2026, 15:00 UTC = 10:00 CDT.
const NOW = new Date("2026-09-14T15:00:00Z");

function row(
  over: Partial<RecentActivityRow> & { id: string }
): RecentActivityRow {
  return {
    name: `User ${over.id}`,
    image: null,
    lastLoginAt: null,
    lastSeenAt: null,
    ...over,
  };
}

describe("nameInitials", () => {
  it("uses first and last word", () => {
    expect(nameInitials("Jane Doe")).toBe("JD");
    expect(nameInitials("  Mary Ann Smith ")).toBe("MS");
  });

  it("uses a single letter when there is only one name", () => {
    expect(nameInitials("Madonna")).toBe("M");
  });

  it("falls back when the name is empty", () => {
    expect(nameInitials("")).toBe("?");
    expect(nameInitials("   ")).toBe("?");
  });
});

describe("parseHiddenActiveUserEmails", () => {
  it("is empty when the env var is unset or blank", () => {
    expect(parseHiddenActiveUserEmails(undefined)).toEqual([]);
    expect(parseHiddenActiveUserEmails("")).toEqual([]);
    expect(parseHiddenActiveUserEmails("  , ,")).toEqual([]);
  });

  it("lowercases and trims a comma-separated list", () => {
    expect(
      parseHiddenActiveUserEmails(" Ops@Example.org , admin@example.org ")
    ).toEqual(["ops@example.org", "admin@example.org"]);
  });
});

describe("previousCalendarDay", () => {
  it("crosses month and year boundaries", () => {
    expect(previousCalendarDay("2026-09-01")).toBe("2026-08-31");
    expect(previousCalendarDay("2026-01-01")).toBe("2025-12-31");
  });
});

describe("isYesterdayOrToday", () => {
  it("counts activity from today in Chicago", () => {
    expect(isYesterdayOrToday(new Date("2026-09-14T16:00:00Z"), NOW, TZ)).toBe(
      true
    );
  });

  it("counts activity from yesterday in Chicago", () => {
    expect(isYesterdayOrToday(new Date("2026-09-13T17:00:00Z"), NOW, TZ)).toBe(
      true
    );
  });

  it("does not count the day before yesterday", () => {
    expect(isYesterdayOrToday(new Date("2026-09-12T20:00:00Z"), NOW, TZ)).toBe(
      false
    );
  });
});

describe("selectRecentActiveUsers", () => {
  it("keeps the later of lastSeenAt and lastLoginAt", () => {
    const users = selectRecentActiveUsers(
      [
        row({
          id: "a",
          name: "Ada West",
          lastLoginAt: "2026-09-01T00:00:00Z",
          lastSeenAt: "2026-09-14T12:00:00Z",
        }),
      ],
      NOW,
      TZ
    );
    expect(users).toEqual([{ id: "a", name: "Ada West", image: null }]);
  });

  it("includes a user who only has a recent login", () => {
    const users = selectRecentActiveUsers(
      [row({ id: "b", name: "Bea East", lastLoginAt: "2026-09-13T18:00:00Z" })],
      NOW,
      TZ
    );
    expect(users.map((u) => u.id)).toEqual(["b"]);
  });

  it("drops users with no recent activity", () => {
    const users = selectRecentActiveUsers(
      [
        row({ id: "old", lastSeenAt: "2026-08-01T00:00:00Z" }),
        row({ id: "never" }),
      ],
      NOW,
      TZ
    );
    expect(users).toEqual([]);
  });

  it("sorts most recently active first, then by name", () => {
    const users = selectRecentActiveUsers(
      [
        row({
          id: "c",
          name: "Cara",
          lastSeenAt: "2026-09-14T12:00:00Z",
        }),
        row({
          id: "a",
          name: "Ada",
          lastSeenAt: "2026-09-14T14:00:00Z",
        }),
        row({
          id: "b",
          name: "Bea",
          lastSeenAt: "2026-09-14T14:00:00Z",
        }),
      ],
      NOW,
      TZ
    );
    expect(users.map((u) => u.id)).toEqual(["a", "b", "c"]);
  });
});

describe("splitActiveAvatars", () => {
  it("shows everyone when there are five or fewer", () => {
    expect(splitActiveAvatars([1, 2, 3, 4, 5])).toEqual({
      visible: [1, 2, 3, 4, 5],
      overflow: [],
    });
  });

  it("caps the strip at five and keeps the rest for the overflow chip", () => {
    expect(splitActiveAvatars([1, 2, 3, 4, 5, 6, 7])).toEqual({
      visible: [1, 2, 3, 4, 5],
      overflow: [6, 7],
    });
  });
});
