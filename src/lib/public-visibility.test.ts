import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PUBLIC_VIEW_DELAY_DAYS,
  PUBLIC_VIEW_DELAY_OPTIONS,
  formatDelayDays,
  isPubliclyVisible,
  isValidDelayHours,
  publicReleaseAt,
  publicReleaseCountdown,
} from "./public-visibility";
import { validateTenantSettingValue } from "./settings";

describe("isValidDelayHours", () => {
  it("accepts immediate and whole days up to the cap", () => {
    for (const h of [0, 24, 48, 72, 168, 240, MAX_PUBLIC_VIEW_DELAY_DAYS * 24]) {
      expect(isValidDelayHours(h)).toBe(true);
    }
  });

  it("rejects partial days, negatives, non-integers and over-cap values", () => {
    for (const h of [1, 36, -24, 12.5, NaN, (MAX_PUBLIC_VIEW_DELAY_DAYS + 1) * 24]) {
      expect(isValidDelayHours(h)).toBe(false);
    }
  });

  it("every preset is valid", () => {
    for (const o of PUBLIC_VIEW_DELAY_OPTIONS) expect(isValidDelayHours(Number(o.value))).toBe(true);
  });
});

describe("formatDelayDays", () => {
  it("leads with days and puts hours in parentheses", () => {
    expect(formatDelayDays(24)).toBe("1 day (24 hours)");
    expect(formatDelayDays(168)).toBe("7 days (168 hours)");
  });
});

describe("publicViewDelayHours write validation", () => {
  it("accepts a custom number of days expressed in hours", () => {
    expect(validateTenantSettingValue("publicViewDelayHours", "240")).toBeNull();
    expect(validateTenantSettingValue("publicViewDelayHours", "0")).toBeNull();
  });

  it("rejects values the read clamp would silently turn into immediate", () => {
    for (const v of ["36", "-24", "abc", "24.5", "9999"]) {
      expect(validateTenantSettingValue("publicViewDelayHours", v)).not.toBeNull();
    }
  });
});

describe("publicReleaseCountdown", () => {
  // 6:00 PM Chicago (CDT, UTC-5) on 2026-10-07 is 23:00 UTC.
  const meeting = { status: "PUBLISHED", date: "2026-10-07", time: "6:00 PM" };
  const at = (iso: string) => Date.parse(iso);

  it("counts hours up to and including three days", () => {
    // Released 72h before 23:00 UTC Oct 7 = 23:00 UTC Oct 4.
    expect(publicReleaseCountdown(meeting, 72, "America/Chicago", at("2026-10-04T00:00:00Z"))).toBe("23 hours");
    expect(publicReleaseCountdown(meeting, 72, "America/Chicago", at("2026-10-03T23:00:00Z"))).toBe("24 hours");
    expect(publicReleaseCountdown(meeting, 168, "America/Chicago", at("2026-09-27T23:00:00Z"))).toBe("72 hours");
  });

  it("switches to days past three days, rounding up", () => {
    expect(publicReleaseCountdown(meeting, 168, "America/Chicago", at("2026-09-27T22:00:00Z"))).toBe("4 days");
    expect(publicReleaseCountdown(meeting, 168, "America/Chicago", at("2026-09-25T00:00:00Z"))).toBe("6 days");
  });

  it("rounds a partial hour up and never says 0", () => {
    expect(publicReleaseCountdown(meeting, 24, "America/Chicago", at("2026-10-06T22:30:00Z"))).toBe("1 hour");
  });

  it("reads the meeting time in the district's zone", () => {
    // 6 PM Pacific (PDT, UTC-7) is 01:00 UTC the next day, two hours after Central.
    const central = publicReleaseCountdown(meeting, 24, "America/Chicago", at("2026-10-06T00:00:00Z"));
    const pacific = publicReleaseCountdown(meeting, 24, "America/Los_Angeles", at("2026-10-06T00:00:00Z"));
    expect(central).toBe("23 hours");
    expect(pacific).toBe("25 hours");
  });

  it("is null when there is nothing to wait for", () => {
    const now = at("2026-10-01T00:00:00Z");
    expect(publicReleaseCountdown({ ...meeting, status: "REVIEW" }, 72, "America/Chicago", now)).toBeNull();
    expect(publicReleaseCountdown(meeting, 0, "America/Chicago", now)).toBeNull();
    expect(publicReleaseCountdown(meeting, 72, "America/Chicago", at("2026-10-05T00:00:00Z"))).toBeNull();
    expect(publicReleaseCountdown({ ...meeting, time: "" }, 72, "America/Chicago", now)).toBeNull();
  });
});

describe("isPubliclyVisible and publicReleaseAt in the district's zone", () => {
  // 6:00 PM on 2026-10-07, read as the district's wall clock:
  //   Eastern (EDT, UTC-4)  -> 22:00Z      Central (CDT, UTC-5) -> 23:00Z
  //   Pacific (PDT, UTC-7)  -> 01:00Z on the 8th
  // With a 24-hour delay the agenda opens one day earlier in each case.
  const meeting = { date: "2026-10-07", time: "6:00 PM" };
  const anon = null;
  const at = (iso: string) => new Date(iso);
  const visibleAt = (iso: string, zone: string, delayHours = 24) => {
    vi.useFakeTimers();
    vi.setSystemTime(at(iso));
    return isPubliclyVisible(meeting, anon, delayHours, zone);
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens an Eastern district's agenda at the Eastern instant, an hour before Central's", () => {
    // Central opens 23:00Z Oct 6. At 22:30Z an Eastern district is already open;
    // the old Central-only gate would have still said hidden.
    expect(visibleAt("2026-10-06T22:30:00Z", "America/New_York")).toBe(true);
    expect(visibleAt("2026-10-06T22:30:00Z", "America/Chicago")).toBe(false);
  });

  it("flips on the exact millisecond", () => {
    expect(visibleAt("2026-10-06T21:59:59.999Z", "America/New_York")).toBe(false);
    expect(visibleAt("2026-10-06T22:00:00.000Z", "America/New_York")).toBe(true);
  });

  it("holds a Pacific district's agenda until its own instant, not Central's", () => {
    // The early direction is the one that matters on a privacy gate: Central's
    // 23:00Z has passed, but 6 PM Pacific is two hours later in real time.
    expect(visibleAt("2026-10-07T00:30:00Z", "America/Chicago")).toBe(true);
    expect(visibleAt("2026-10-07T00:30:00Z", "America/Los_Angeles")).toBe(false);
    expect(visibleAt("2026-10-07T01:00:00Z", "America/Los_Angeles")).toBe(true);
  });

  it("reads a zone without DST as fixed", () => {
    // Phoenix is UTC-7 all year: 6 PM on Oct 7 is 01:00Z on the 8th, same as PDT.
    expect(visibleAt("2026-10-07T00:59:00Z", "America/Phoenix")).toBe(false);
    expect(visibleAt("2026-10-07T01:00:00Z", "America/Phoenix")).toBe(true);
  });

  it("follows the zone across the fall-back change", () => {
    // 2026-11-10 is after DST ends, so Eastern is EST (UTC-5): 6 PM is 23:00Z.
    const winter = { date: "2026-11-10", time: "6:00 PM" };
    vi.useFakeTimers();
    vi.setSystemTime(at("2026-11-09T22:59:00Z"));
    expect(isPubliclyVisible(winter, anon, 24, "America/New_York")).toBe(false);
    vi.setSystemTime(at("2026-11-09T23:00:00Z"));
    expect(isPubliclyVisible(winter, anon, 24, "America/New_York")).toBe(true);
  });

  it("never holds anything back from a signed-in user", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2026-09-01T00:00:00Z"));
    for (const role of ["PUBLIC", "READER", "BOARD_MEMBER", "SUPERUSER"]) {
      expect(isPubliclyVisible(meeting, { id: "u1", role }, 24, "America/New_York")).toBe(true);
    }
    // ...and an anonymous visitor is held at that same moment.
    expect(isPubliclyVisible(meeting, anon, 24, "America/New_York")).toBe(false);
  });

  it("opens immediately when the district set no delay", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2026-01-01T00:00:00Z"));
    expect(isPubliclyVisible(meeting, anon, 0, "America/New_York")).toBe(true);
  });

  it("still fails open when the time cannot be parsed, whatever the zone", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2026-01-01T00:00:00Z"));
    for (const zone of ["America/New_York", "America/Chicago", "America/Los_Angeles"]) {
      expect(isPubliclyVisible({ date: "2026-10-07", time: "" }, anon, 24, zone)).toBe(true);
      expect(isPubliclyVisible({ date: "2026-10-07", time: "evening" }, anon, 24, zone)).toBe(true);
      expect(isPubliclyVisible({ date: "10/07/2026", time: "6:00 PM" }, anon, 24, zone)).toBe(true);
    }
  });

  it("publicReleaseAt names the district's instant", () => {
    expect(publicReleaseAt(meeting, 24, "America/New_York")?.toISOString()).toBe("2026-10-06T22:00:00.000Z");
    expect(publicReleaseAt(meeting, 24, "America/Chicago")?.toISOString()).toBe("2026-10-06T23:00:00.000Z");
    expect(publicReleaseAt(meeting, 72, "America/Los_Angeles")?.toISOString()).toBe("2026-10-05T01:00:00.000Z");
  });

  it("publicReleaseAt is null when there is no hold, and when the time does not parse", () => {
    expect(publicReleaseAt(meeting, 0, "America/New_York")).toBeNull();
    expect(publicReleaseAt({ ...meeting, time: "" }, 24, "America/New_York")).toBeNull();
  });

  it("the gate, the release time and the countdown all name the same instant", () => {
    // The Notify Public email promises publicReleaseAt(); the dashboard bar
    // counts to publicReleaseCountdown(); a reporter's click meets
    // isPubliclyVisible(). They are three readings of one moment.
    for (const zone of [
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Phoenix",
      "America/Los_Angeles",
      "America/Anchorage",
      "Pacific/Honolulu",
    ]) {
      const release = publicReleaseAt(meeting, 48, zone)!;
      const ms = release.getTime();

      vi.useFakeTimers();
      vi.setSystemTime(ms - 1);
      expect(isPubliclyVisible(meeting, anon, 48, zone), `${zone} just before`).toBe(false);
      vi.setSystemTime(ms);
      expect(isPubliclyVisible(meeting, anon, 48, zone), `${zone} at release`).toBe(true);
      vi.useRealTimers();

      const published = { status: "PUBLISHED", ...meeting };
      expect(publicReleaseCountdown(published, 48, zone, ms - 1), `${zone} countdown before`).toBe("1 hour");
      expect(publicReleaseCountdown(published, 48, zone, ms), `${zone} countdown at release`).toBeNull();
    }
  });
});
