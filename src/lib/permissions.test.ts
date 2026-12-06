import { describe, expect, it } from "vitest";
import {
  AI_REVIEW_ROLES,
  boardAudioWindowOpen,
  canCallAboutMeeting,
  canEditUserEmails,
  canCallAboutMeetingStatus,
  phoneBriefingStatuses,
  canUseAiReviews,
  canUsePhoneBriefing,
} from "./permissions";

const user = (role: string) => ({ id: "u1", role }) as Parameters<typeof canUseAiReviews>[0];

describe("AI reviews", () => {
  it("admit superusers and the platform admin only", () => {
    expect(canUseAiReviews(user("PLATFORM_ADMIN"))).toBe(true);
    expect(canUseAiReviews(user("SUPERUSER"))).toBe(true);
    for (const role of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"]) {
      expect(canUseAiReviews(user(role))).toBe(false);
    }
    expect(canUseAiReviews(null)).toBe(false);
  });

  it("keeps the requireRole() list in step with the predicate", () => {
    const allRoles = [
      "PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF",
      "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC",
    ];
    const listed = allRoles.filter((r) => (AI_REVIEW_ROLES as readonly string[]).includes(r));
    const allowed = allRoles.filter((r) => canUseAiReviews(user(r)));
    expect(listed).toEqual(allowed);
  });
});

describe("phone briefing", () => {
  it("is for the board and the admins who run the meeting, not staff", () => {
    for (const role of ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"]) {
      expect(canUsePhoneBriefing(role)).toBe(true);
    }
    for (const role of ["PLATFORM_ADMIN", "STAFF", "READER", "PUBLIC", "", null, undefined]) {
      expect(canUsePhoneBriefing(role)).toBe(false);
    }
  });
});

describe("board audio window", () => {
  const at = (iso: string) => new Date(iso + "T12:00:00");

  it("stays open through the seventh day after the meeting", () => {
    expect(boardAudioWindowOpen("2026-09-30", at("2026-09-30"))).toBe(true);
    expect(boardAudioWindowOpen("2026-09-30", at("2026-10-07"))).toBe(true);
    expect(boardAudioWindowOpen("2026-09-30", at("2026-10-08"))).toBe(false);
  });

  it("closes the review call to every role once the meeting is a week old", () => {
    const late = "2020-01-01";
    for (const role of ["BOARD_MEMBER", "BOARD_PRESIDENT", "ADMIN", "SUPERUSER"]) {
      expect(canCallAboutMeeting(role, true, late)).toBe(false);
    }
    expect(canCallAboutMeeting("SUPERUSER", false, late)).toBe(false);
    expect(canCallAboutMeeting("STAFF", true, late)).toBe(false);
  });

  it("keeps the review call open for editors through the seventh day, whatever the board switch says", () => {
    const now = new Date();
    const ago = (days: number) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    expect(canCallAboutMeeting("SUPERUSER", false, ago(7))).toBe(true);
    expect(canCallAboutMeeting("ADMIN", false, ago(7))).toBe(true);
    expect(canCallAboutMeeting("SUPERUSER", true, ago(8))).toBe(false);
    expect(canCallAboutMeeting("ADMIN", true, ago(8))).toBe(false);
    expect(canCallAboutMeeting("BOARD_MEMBER", false, ago(0))).toBe(false);
    expect(canCallAboutMeeting("BOARD_MEMBER", true, ago(7))).toBe(true);
  });

  it("still honors the per-meeting switch inside the window", () => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(canCallAboutMeeting("BOARD_MEMBER", true, today)).toBe(true);
    expect(canCallAboutMeeting("BOARD_MEMBER", false, today)).toBe(false);
  });
});

describe("phone briefing by meeting status", () => {
  it("is open to every briefing role once published", () => {
    for (const role of ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"]) {
      expect(canCallAboutMeetingStatus(role, "PUBLISHED", "PRESIDENT")).toBe(true);
    }
  });

  it("has no briefing for a draft, superusers included", () => {
    for (const role of ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC", null]) {
      expect(canCallAboutMeetingStatus(role, "DRAFT", "BOARD")).toBe(false);
    }
  });

  it("adds the board's preview audience in review, as the app does", () => {
    expect(canCallAboutMeetingStatus("SUPERUSER", "REVIEW", "PRESIDENT")).toBe(true);
    expect(canCallAboutMeetingStatus("BOARD_PRESIDENT", "REVIEW", "PRESIDENT")).toBe(true);
    expect(canCallAboutMeetingStatus("BOARD_MEMBER", "REVIEW", "PRESIDENT")).toBe(false);
    expect(canCallAboutMeetingStatus("BOARD_MEMBER", "REVIEW", "BOARD")).toBe(true);
    expect(canCallAboutMeetingStatus("ADMIN", "REVIEW", "BOARD")).toBe(false);
  });

  it("lists the statuses each role gets a Call tile on", () => {
    expect(phoneBriefingStatuses("SUPERUSER", "PRESIDENT")).toEqual(["REVIEW", "PUBLISHED"]);
    expect(phoneBriefingStatuses("BOARD_PRESIDENT", "PRESIDENT")).toEqual(["REVIEW", "PUBLISHED"]);
    expect(phoneBriefingStatuses("BOARD_MEMBER", "PRESIDENT")).toEqual(["PUBLISHED"]);
    expect(phoneBriefingStatuses("BOARD_MEMBER", "BOARD")).toEqual(["REVIEW", "PUBLISHED"]);
    expect(phoneBriefingStatuses("ADMIN", "BOARD")).toEqual(["PUBLISHED"]);
    expect(phoneBriefingStatuses("STAFF", "BOARD")).toEqual(["PUBLISHED"]);
  });

  it("has no briefing for an archived meeting", () => {
    expect(canCallAboutMeetingStatus("SUPERUSER", "ARCHIVED", "BOARD")).toBe(false);
  });
});

describe("canEditUserEmails", () => {
  const su = { id: "su-1", role: "SUPERUSER" as const };

  it("lets a superuser edit their own addresses", () => {
    expect(canEditUserEmails(su, { id: "su-1", role: "SUPERUSER" })).toBe(true);
  });

  it("refuses a superuser editing a peer superuser (account takeover via sign-in link)", () => {
    expect(canEditUserEmails(su, { id: "su-2", role: "SUPERUSER" })).toBe(false);
  });

  it("lets a superuser edit anyone below SUPERUSER", () => {
    for (const role of ["ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"] as const) {
      expect(canEditUserEmails(su, { id: "x", role })).toBe(true);
    }
  });

  it("lets the platform admin edit a superuser", () => {
    expect(canEditUserEmails({ id: "pa", role: "PLATFORM_ADMIN" }, { id: "su-2", role: "SUPERUSER" })).toBe(true);
  });

  it("refuses a PLATFORM_ADMIN target row and any non-superuser actor", () => {
    expect(canEditUserEmails(su, { id: "pa", role: "PLATFORM_ADMIN" })).toBe(false);
    expect(canEditUserEmails({ id: "a", role: "ADMIN" }, { id: "s", role: "STAFF" })).toBe(false);
  });
});
