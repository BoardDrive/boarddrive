import { describe, it, expect } from "vitest";
import { timeTo12h, timeTo24h } from "./meeting-time";
import { getMeetingScheduledAt } from "./public-visibility";

describe("timeTo24h", () => {
  it("converts the 12-hour shape the app stores", () => {
    expect(timeTo24h("7:00 PM")).toBe("19:00");
    expect(timeTo24h("7:00 AM")).toBe("07:00");
    expect(timeTo24h("11:30 AM")).toBe("11:30");
  });

  it("gets both noon and midnight right", () => {
    // The two cases a naive `h % 12` or `h + 12` gets backwards.
    expect(timeTo24h("12:00 AM")).toBe("00:00");
    expect(timeTo24h("12:00 PM")).toBe("12:00");
  });

  it("is case- and space-insensitive, like the stored values are not", () => {
    expect(timeTo24h("7:00 pm")).toBe("19:00");
    expect(timeTo24h("7:00PM")).toBe("19:00");
  });

  it("returns empty for anything it cannot parse", () => {
    for (const bad of ["", "19:00", "garbage", "7 PM"]) {
      expect(timeTo24h(bad), bad).toBe("");
    }
  });

  it("rejects out-of-range values the regex alone would let through", () => {
    // "25:00 PM" matched the \d{1,2} hour and came back "37:00" before the
    // range check — the same bound getMeetingScheduledAt applies.
    for (const bad of ["25:00 PM", "0:30 AM", "13:00 PM", "7:99 PM"]) {
      expect(timeTo24h(bad), bad).toBe("");
    }
  });
});

describe("timeTo12h", () => {
  it("round-trips with timeTo24h", () => {
    for (const t of ["12:00 AM", "7:00 AM", "11:30 AM", "12:00 PM", "7:00 PM", "11:45 PM"]) {
      expect(timeTo12h(timeTo24h(t)), t).toBe(t);
    }
  });

  it("pads minutes but not hours, matching the stored shape", () => {
    expect(timeTo12h("19:05")).toBe("7:05 PM");
    expect(timeTo12h("09:00")).toBe("9:00 AM");
  });

  it("maps hour 0 to 12 AM rather than 0 AM", () => {
    expect(timeTo12h("00:30")).toBe("12:30 AM");
  });
});

/**
 * The reason the stored shape is not a display preference: public-visibility
 * re-parses it to decide when a published agenda goes public. A value
 * timeTo12h produces that getMeetingScheduledAt cannot read would silently
 * fall back to visible-immediately.
 */
describe("output stays readable by the public-visibility parser", () => {
  it("parses every hour of the day", () => {
    for (let h = 0; h < 24; h++) {
      const stored = timeTo12h(`${String(h).padStart(2, "0")}:30`);
      expect(getMeetingScheduledAt("2026-09-11", stored), stored).not.toBeNull();
    }
  });

  it("parses the signup wizard's prefilled 19:00", () => {
    expect(getMeetingScheduledAt("2026-09-11", timeTo12h("19:00"))).not.toBeNull();
  });
});
