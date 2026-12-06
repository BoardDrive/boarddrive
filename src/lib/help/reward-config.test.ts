import { describe, expect, it } from "vitest";
import {
  MAX_REWARD_CENTS,
  REWARD_SETTING_KEYS as K,
  overYearlyCap,
  parseParticipants,
  parseRewardConfig,
  rewardSettingError,
  watchedLongEnough,
  yearStart,
} from "./reward-config";

describe("parseRewardConfig", () => {
  it("is off with defaults when nothing is set", () => {
    expect(parseRewardConfig({}, 25)).toEqual({
      enabled: false,
      amountCents: 2500,
      threshold: 15,
      maxPerDistrict: 2,
      annualCapCents: MAX_REWARD_CENTS,
    });
  });

  it("never lets a stored amount or yearly cap exceed $99", () => {
    const cfg = parseRewardConfig({ [K.amountCents]: "50000", [K.annualCapCents]: "100000" }, 25);
    expect(cfg.amountCents).toBe(MAX_REWARD_CENTS);
    expect(cfg.annualCapCents).toBe(MAX_REWARD_CENTS);
  });

  it("caps the threshold at the number of videos that exist", () => {
    expect(parseRewardConfig({ [K.threshold]: "40" }, 25).threshold).toBe(25);
    expect(parseRewardConfig({}, 10).threshold).toBe(10);
  });

  it("ignores garbage rather than trusting it", () => {
    const cfg = parseRewardConfig({ [K.amountCents]: "-5", [K.threshold]: "abc", [K.enabled]: "yes" }, 25);
    expect(cfg.amountCents).toBe(2500);
    expect(cfg.threshold).toBe(15);
    expect(cfg.enabled).toBe(false);
  });
});

describe("rewardSettingError", () => {
  it("refuses an amount over $99 or under $1", () => {
    expect(rewardSettingError(K.amountCents, "10000")).toMatch(/between/);
    expect(rewardSettingError(K.amountCents, "50")).toMatch(/between/);
    expect(rewardSettingError(K.amountCents, "9900")).toBeNull();
  });

  it("refuses non-numbers and a non-boolean switch", () => {
    expect(rewardSettingError(K.threshold, "1.5")).toMatch(/whole number/);
    expect(rewardSettingError(K.enabled, "on")).toMatch(/true or false/);
  });

  it("allows blank (back to default) and leaves other keys alone", () => {
    expect(rewardSettingError(K.maxPerDistrict, "")).toBeNull();
    expect(rewardSettingError("emailFrom", "anything")).toBeNull();
  });
});

describe("watchedLongEnough", () => {
  const start = new Date("2026-10-14T12:00:00Z");
  it("needs 80% of the video's length on the server clock", () => {
    expect(watchedLongEnough(start, new Date(start.getTime() + 79_000), 100)).toBe(false);
    expect(watchedLongEnough(start, new Date(start.getTime() + 80_000), 100)).toBe(true);
  });
});

describe("overYearlyCap", () => {
  it("counts what was already earned this year", () => {
    expect(overYearlyCap(5000, 4000, 9900)).toBe(false);
    expect(overYearlyCap(8000, 4000, 9900)).toBe(true);
  });
});

describe("parseParticipants", () => {
  it("reads a JSON list of ids and treats anything else as nobody", () => {
    expect(parseParticipants('["a","b"]')).toEqual(["a", "b"]);
    expect(parseParticipants('["a",3]')).toEqual(["a"]);
    expect(parseParticipants("not json")).toEqual([]);
    expect(parseParticipants('{"a":1}')).toEqual([]);
    expect(parseParticipants(null)).toEqual([]);
  });
});

describe("yearStart", () => {
  it("is Jan 1 UTC of the same year", () => {
    expect(yearStart(new Date("2026-10-14T12:00:00Z")).toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });
});
