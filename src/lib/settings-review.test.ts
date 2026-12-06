import { describe, expect, it } from "vitest";
import {
  SETTINGS_REVIEW_WINDOW_DAYS,
  collapsedCookieMaxAgeDays,
  cookieWithTenant,
  cookieWithoutTenant,
  describeDefaultTemplate,
  describeMeetingDefaults,
  describePublicVisibility,
  describeUsers,
  isSettingsReviewCollapsed,
  isSettingsReviewDue,
  isSettingsReviewSnoozed,
  snoozeCookieValue,
  snoozeExpiry,
} from "./settings-review";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-10-04T12:00:00Z");

describe("isSettingsReviewDue", () => {
  it("is due before anyone has a recorded sign-in", () => {
    expect(isSettingsReviewDue({ reviewedAt: null, firstSignInAt: null, now })).toBe(true);
  });

  it("is due inside the window", () => {
    const firstSignInAt = new Date(now.getTime() - (SETTINGS_REVIEW_WINDOW_DAYS - 1) * DAY);
    expect(isSettingsReviewDue({ reviewedAt: null, firstSignInAt, now })).toBe(true);
  });

  it("expires once the window has passed", () => {
    const firstSignInAt = new Date(now.getTime() - SETTINGS_REVIEW_WINDOW_DAYS * DAY);
    expect(isSettingsReviewDue({ reviewedAt: null, firstSignInAt, now })).toBe(false);
  });

  it("ends as soon as a superuser marks it reviewed", () => {
    expect(
      isSettingsReviewDue({ reviewedAt: "2026-10-03T09:00:00.000Z", firstSignInAt: now, now })
    ).toBe(false);
  });

  it("treats a blank reviewedAt as not reviewed", () => {
    expect(isSettingsReviewDue({ reviewedAt: "  ", firstSignInAt: now, now })).toBe(true);
  });
});

describe("snooze cookie", () => {
  it("is scoped to the tenant it was set in", () => {
    const value = snoozeCookieValue(undefined, "t1");
    expect(isSettingsReviewSnoozed(value, "t1")).toBe(true);
    expect(isSettingsReviewSnoozed(value, "t2")).toBe(false);
  });

  it("keeps other districts and does not duplicate", () => {
    const value = snoozeCookieValue(snoozeCookieValue("t1", "t2"), "t1");
    expect(value.split(",").sort()).toEqual(["t1", "t2"]);
  });

  it("does not match on a substring", () => {
    expect(isSettingsReviewSnoozed("t10", "t1")).toBe(false);
    expect(isSettingsReviewSnoozed(undefined, "t1")).toBe(false);
  });
});

describe("collapse cookie", () => {
  it("is scoped to the tenant it was set in", () => {
    const value = cookieWithTenant(undefined, "t1");
    expect(isSettingsReviewCollapsed(value, "t1")).toBe(true);
    expect(isSettingsReviewCollapsed(value, "t2")).toBe(false);
  });

  it("removes a district without touching others", () => {
    expect(cookieWithoutTenant("t1,t2", "t1")).toBe("t2");
    expect(cookieWithoutTenant("t1", "t1")).toBe("");
    expect(isSettingsReviewCollapsed(cookieWithoutTenant("t1,t2", "t1"), "t1")).toBe(false);
  });

  it("lasts as long as the review window", () => {
    expect(collapsedCookieMaxAgeDays()).toBe(SETTINGS_REVIEW_WINDOW_DAYS);
  });
});

describe("snoozeExpiry", () => {
  it("is the next local midnight", () => {
    const late = new Date(2026, 9, 4, 23, 59);
    expect(snoozeExpiry(late)).toEqual(new Date(2026, 9, 5, 0, 0));
    const early = new Date(2026, 9, 4, 0, 1);
    expect(snoozeExpiry(early)).toEqual(new Date(2026, 9, 5, 0, 0));
  });

  it("rolls over month and year ends", () => {
    expect(snoozeExpiry(new Date(2026, 9, 31, 15))).toEqual(new Date(2026, 10, 1));
    expect(snoozeExpiry(new Date(2026, 11, 31, 15))).toEqual(new Date(2027, 0, 1));
  });
});

describe("current-value descriptions", () => {
  it("describes meeting defaults", () => {
    expect(describeMeetingDefaults(null, null)).toBe("No default time or location");
    expect(describeMeetingDefaults("7:00 PM", "")).toBe("7:00 PM · no default location");
    expect(describeMeetingDefaults("", "Board Room")).toBe("No default time · Board Room");
    expect(describeMeetingDefaults("7:00 PM", "Board Room")).toBe("7:00 PM · Board Room");
  });

  it("describes users", () => {
    expect(describeUsers(1, 0)).toBe("1 superuser · no board members yet");
    expect(describeUsers(2, 1)).toBe("2 superusers · 1 board member");
    expect(describeUsers(1, 5)).toBe("1 superuser · 5 board members");
  });

  it("describes visibility and template", () => {
    expect(describePublicVisibility("hidden")).toBe("Published agendas are hidden from the public");
    expect(describePublicVisibility("pdf")).toBe("The public sees a list of meetings with agenda PDFs");
    expect(describePublicVisibility("full")).toBe("Anyone can view published agendas");
    expect(describeDefaultTemplate("Regular Board Meeting")).toBe("★ Regular Board Meeting");
    expect(describeDefaultTemplate(null)).toBe("No default template");
  });
});
