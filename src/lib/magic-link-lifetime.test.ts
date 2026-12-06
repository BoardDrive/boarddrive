import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  DEFAULT_MAGIC_LINK_LIFETIME_HOURS,
  MAGIC_LINK_LIFETIME_CHOICES,
  MAGIC_LINK_LIFETIME_SETTING_KEY,
  isMagicLinkLifetimeHours,
  magicLinkLifetimeLabel,
  magicLinkLifetimeMs,
  parseMagicLinkLifetimeHours,
} from "./magic-link-lifetime";
import { TENANT_WRITABLE_SETTING_KEYS, validateTenantSettingValue } from "./settings";

describe("magic link lifetime choices", () => {
  it("offers exactly 24, 48 and 72 hours", () => {
    expect([...MAGIC_LINK_LIFETIME_CHOICES]).toEqual([24, 48, 72]);
  });

  it("defaults to today's 24 hours, so an untouched district is unchanged", () => {
    expect(DEFAULT_MAGIC_LINK_LIFETIME_HOURS).toBe(24);
  });

  it("converts to milliseconds", () => {
    expect(magicLinkLifetimeMs(24)).toBe(24 * 60 * 60 * 1000);
    expect(magicLinkLifetimeMs(72)).toBe(72 * 60 * 60 * 1000);
  });

  it("labels the window for the email copy", () => {
    expect(magicLinkLifetimeLabel(48)).toBe("48 hours");
  });
});

describe("parseMagicLinkLifetimeHours", () => {
  it("accepts each offered choice as a string or a number", () => {
    for (const hours of MAGIC_LINK_LIFETIME_CHOICES) {
      expect(parseMagicLinkLifetimeHours(String(hours))).toBe(hours);
      expect(parseMagicLinkLifetimeHours(hours)).toBe(hours);
    }
  });

  it("tolerates surrounding whitespace from a stored settings row", () => {
    expect(parseMagicLinkLifetimeHours(" 48 ")).toBe(48);
  });

  // The whole point of a fixed list: nothing may resolve to a LONGER window
  // than the district explicitly chose. Every rejection lands on the default.
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["not a number", "soon"],
    ["off the list", "36"],
    ["above the ceiling", "168"],
    ["below the floor", "1"],
    ["zero", "0"],
    ["negative", "-24"],
    ["infinite", Infinity],
    ["NaN", NaN],
    ["an object", { hours: 72 }],
  ])("fails closed to the default for %s", (_label, raw) => {
    expect(parseMagicLinkLifetimeHours(raw)).toBe(DEFAULT_MAGIC_LINK_LIFETIME_HOURS);
  });

  it("never returns a value outside the offered choices", () => {
    const inputs = ["24", "48", "72", "36", "999", "", null, undefined, "abc", -1];
    for (const raw of inputs) {
      expect(isMagicLinkLifetimeHours(parseMagicLinkLifetimeHours(raw))).toBe(true);
    }
  });
});

describe("magicLinkLifetimeHours as a tenant setting", () => {
  // A key missing from this set 400s the ENTIRE settings page, not just its own
  // field — the page saves every value it manages in one batch.
  it("is writable by a tenant SUPERUSER", () => {
    expect(TENANT_WRITABLE_SETTING_KEYS.has(MAGIC_LINK_LIFETIME_SETTING_KEY)).toBe(true);
  });

  it("accepts each offered choice", () => {
    for (const hours of MAGIC_LINK_LIFETIME_CHOICES) {
      expect(validateTenantSettingValue(MAGIC_LINK_LIFETIME_SETTING_KEY, String(hours))).toBeNull();
    }
  });

  it("accepts empty, which the resolver reads as the default", () => {
    expect(validateTenantSettingValue(MAGIC_LINK_LIFETIME_SETTING_KEY, "")).toBeNull();
  });

  it.each(["36", "168", "0", "-24", "soon", "24h"])(
    "rejects %s at the route boundary rather than storing it",
    (value) => {
      expect(validateTenantSettingValue(MAGIC_LINK_LIFETIME_SETTING_KEY, value)).toContain(
        MAGIC_LINK_LIFETIME_SETTING_KEY
      );
    }
  );
});

describe("the mailer honours the setting", () => {
  const source = readFileSync(
    join(process.cwd(), "src/ee/auth/send-magic-link.ts"),
    "utf8"
  );

  it("no longer hardcodes a 24-hour token lifetime", () => {
    expect(source).not.toContain("TOKEN_LIFETIME_MS");
    expect(source).toContain("magicLinkLifetimeMs(lifetimeHours)");
  });

  // If the copy said "24 hours" while the row expired in 72, the email would be
  // lying to a board member about how long they have.
  it("derives the 'expires in' copy from the same value as the token", () => {
    expect(source).not.toContain("expires in 24 hours");
    expect(source.match(/magicLinkLifetimeLabel\(lifetimeHours\)/g)?.length).toBe(2);
  });
});
