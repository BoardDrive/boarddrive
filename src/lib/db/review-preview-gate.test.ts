import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Review preview gate: whether a BOARD_MEMBER sees a meeting in REVIEW.
 *
 * REVIEW is exposed on four surfaces — the dashboard, the archive list, the
 * sidebar feed and the by-id detail routes — and the setting is only worth
 * having if all four ask the same question. Two of them go through the pure
 * gates asserted here; the other two (getDashboardMeetings, the sidebar feed)
 * build SQL and are not reachable without a database, so they call the same
 * `canPreviewReviewMeeting` helper this file also pins.
 *
 * The resolver's fallbacks are the other half. `getHideFromPublic` throws
 * without a tenant because its safe answer depends on a stored value; this
 * one's safe answer is a constant, so it narrows instead — asserted below so a
 * later "just default to BOARD, it's friendlier" cannot pass quietly.
 *
 * The databases are mocked; what is under test is the gate, not Postgres.
 */

let tenantId: string | null = "t1";
const settingRead = vi.fn<(key: string, id: string) => Promise<string | null>>();

vi.mock("../tenant", () => ({
  getTenantContext: async () => ({ id: tenantId, plan: "DEFAULT", slug: "d" }),
  getTenantId: async () => tenantId,
}));

vi.mock("../settings", () => ({
  getTenantSetting: (key: string, id: string) => settingRead(key, id),
  getTenantSettings: async () => ({}),
}));

vi.mock("./tenant-db", () => ({
  getTenantDb: async () => {
    throw new Error("getTenantDb() must not be reached by the Review preview gate");
  },
}));

const { getReviewPreviewAudience, meetingHiddenFromViewer, meetingVisibleInList } =
  await import("./queries");

const boardMember = { role: "BOARD_MEMBER" as const };
const president = { role: "BOARD_PRESIDENT" as const };

beforeEach(() => {
  tenantId = "t1";
  settingRead.mockReset();
  settingRead.mockResolvedValue(null);
});

describe("getReviewPreviewAudience", () => {
  it("reads the district's own choice", async () => {
    settingRead.mockResolvedValue("BOARD");
    expect(await getReviewPreviewAudience()).toBe("BOARD");
    expect(settingRead).toHaveBeenCalledWith("reviewPreviewAudience", "t1");
  });

  it("defaults an unset district to the president alone", async () => {
    expect(await getReviewPreviewAudience()).toBe("PRESIDENT");
  });

  it("narrows rather than throwing when there is no tenant", async () => {
    tenantId = null;
    expect(await getReviewPreviewAudience()).toBe("PRESIDENT");
  });

  it("narrows when the settings read fails", async () => {
    settingRead.mockRejectedValue(new Error("connection lost"));
    expect(await getReviewPreviewAudience()).toBe("PRESIDENT");
  });
});

describe("meetingHiddenFromViewer", () => {
  it("hides a REVIEW meeting from a board member until the district opts in", () => {
    expect(meetingHiddenFromViewer("REVIEW", boardMember, "PRESIDENT")).toBe(true);
    expect(meetingHiddenFromViewer("REVIEW", boardMember, "BOARD")).toBe(false);
  });

  it("never hides one from the board president", () => {
    expect(meetingHiddenFromViewer("REVIEW", president, "PRESIDENT")).toBe(false);
    expect(meetingHiddenFromViewer("REVIEW", president, "BOARD")).toBe(false);
  });

  it("leaves administrators and staff alone under either setting", () => {
    // They build the agenda — the setting is about the board, and a district
    // that narrows it must not lock its own editors out of a by-id lookup.
    for (const role of ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const) {
      for (const audience of ["PRESIDENT", "BOARD"] as const) {
        expect(
          meetingHiddenFromViewer("REVIEW", { role }, audience),
          `${role}/${audience}`
        ).toBe(false);
      }
    }
  });

  it("still hides REVIEW from anonymous visitors and READERs", () => {
    expect(meetingHiddenFromViewer("REVIEW", null, "BOARD")).toBe(true);
    expect(meetingHiddenFromViewer("REVIEW", { role: "READER" }, "BOARD")).toBe(true);
  });

  it("does not touch the PUBLISHED answer", () => {
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      expect(meetingHiddenFromViewer("PUBLISHED", boardMember, audience)).toBe(false);
      expect(meetingHiddenFromViewer("PUBLISHED", null, audience)).toBe(false);
    }
  });

  it("hides ARCHIVED from everyone who cannot see a DRAFT", () => {
    // Every list already treats ARCHIVED like DRAFT; the single-meeting gate
    // used to let an anonymous visitor read one by URL.
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      expect(meetingHiddenFromViewer("ARCHIVED", null, audience)).toBe(true);
      expect(meetingHiddenFromViewer("ARCHIVED", { role: "READER" }, audience)).toBe(true);
      expect(meetingHiddenFromViewer("ARCHIVED", boardMember, audience)).toBe(true);
      expect(meetingHiddenFromViewer("ARCHIVED", president, audience)).toBe(true);
      for (const role of ["SUPERUSER", "ADMIN", "STAFF"] as const) {
        expect(meetingHiddenFromViewer("ARCHIVED", { role }, audience)).toBe(false);
      }
    }
  });

  it("hides DRAFT from both board roles under either setting", () => {
    // The Review audience decides who previews a FINISHED agenda. It must not
    // become a back door to an unfinished one: a district that opens Review to
    // the whole board is not thereby opening DRAFT to them.
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      expect(meetingHiddenFromViewer("DRAFT", boardMember, audience)).toBe(true);
      expect(meetingHiddenFromViewer("DRAFT", president, audience)).toBe(true);
      expect(meetingHiddenFromViewer("DRAFT", null, audience)).toBe(true);
      // The agenda writers keep it.
      for (const role of ["SUPERUSER", "ADMIN", "STAFF"] as const) {
        expect(meetingHiddenFromViewer("DRAFT", { role }, audience), role).toBe(false);
      }
    }
  });
});

describe("meetingVisibleInList", () => {
  it("enumerates a REVIEW meeting to a board member only when opted in", () => {
    expect(meetingVisibleInList("REVIEW", boardMember, "PRESIDENT")).toBe(false);
    expect(meetingVisibleInList("REVIEW", boardMember, "BOARD")).toBe(true);
  });

  it("keeps the president and the agenda writers in under either setting", () => {
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      expect(meetingVisibleInList("REVIEW", president, audience)).toBe(true);
      for (const role of ["SUPERUSER", "ADMIN", "STAFF"] as const) {
        expect(meetingVisibleInList("REVIEW", { role }, audience), role).toBe(true);
      }
    }
  });

  it("agrees with the detail gate on REVIEW, for every role", () => {
    // The invariant that matters, and the one that was broken: a meeting this
    // list names must be one the same caller can actually open, and a meeting
    // it omits must be one they would be refused. Anything else is either a
    // title disclosed ahead of a 404, or a meeting that exists but cannot be
    // found.
    const roles = [
      "PLATFORM_ADMIN",
      "SUPERUSER",
      "ADMIN",
      "STAFF",
      "BOARD_PRESIDENT",
      "BOARD_MEMBER",
      "READER",
    ] as const;
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      for (const role of roles) {
        expect(
          meetingVisibleInList("REVIEW", { role }, audience),
          `${role}/${audience}`
        ).toBe(!meetingHiddenFromViewer("REVIEW", { role }, audience));
      }
      expect(meetingVisibleInList("REVIEW", null, audience)).toBe(
        !meetingHiddenFromViewer("REVIEW", null, audience)
      );
    }
  });
});
