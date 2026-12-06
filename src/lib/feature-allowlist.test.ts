import { describe, expect, it } from "vitest";
import {
  featureEnabledForUser,
  invalidAllowlistEntries,
  parseEmailAllowlist,
} from "./feature-allowlist";

describe("parseEmailAllowlist", () => {
  it("treats commas, semicolons, and newlines as separators", () => {
    expect(parseEmailAllowlist("a@x.com, b@x.com;c@x.com\nd@x.com")).toEqual([
      "a@x.com",
      "b@x.com",
      "c@x.com",
      "d@x.com",
    ]);
  });

  it("normalises casing and surrounding whitespace", () => {
    expect(parseEmailAllowlist("  Admin@LINCOLNHS.example  ")).toEqual(["admin@lincolnhs.example"]);
  });

  it("absorbs blank entries from trailing separators", () => {
    expect(parseEmailAllowlist("a@x.com,,  ,\n")).toEqual(["a@x.com"]);
  });

  it("reads unset and empty as no list", () => {
    expect(parseEmailAllowlist(null)).toEqual([]);
    expect(parseEmailAllowlist(undefined)).toEqual([]);
    expect(parseEmailAllowlist("   ")).toEqual([]);
  });
});

describe("featureEnabledForUser", () => {
  /**
   * The switch-then-filter ordering is the whole contract: the toggle is a
   * kill switch that no allowlist entry can override, so turning it off is
   * always sufficient.
   */
  it("gives nobody the feature while the toggle is off", () => {
    expect(featureEnabledForUser(false, "", "a@x.com")).toBe(false);
    expect(featureEnabledForUser(false, "a@x.com", "a@x.com")).toBe(false);
  });

  it("gives everyone the feature when on with no list", () => {
    expect(featureEnabledForUser(true, "", "a@x.com")).toBe(true);
    expect(featureEnabledForUser(true, null, "anyone@x.com")).toBe(true);
    // Even an unidentified caller: an empty list narrows nothing.
    expect(featureEnabledForUser(true, "", null)).toBe(true);
  });

  it("narrows to the listed addresses when on with a list", () => {
    const list = "tester@x.com, other@x.com";
    expect(featureEnabledForUser(true, list, "tester@x.com")).toBe(true);
    expect(featureEnabledForUser(true, list, "nobody@x.com")).toBe(false);
  });

  it("matches regardless of casing or padding on either side", () => {
    expect(featureEnabledForUser(true, " Tester@X.com ", "tester@x.com")).toBe(true);
    expect(featureEnabledForUser(true, "tester@x.com", "  TESTER@X.COM  ")).toBe(true);
  });

  it("fails closed for an unidentified caller once a list is set", () => {
    expect(featureEnabledForUser(true, "tester@x.com", null)).toBe(false);
    expect(featureEnabledForUser(true, "tester@x.com", "")).toBe(false);
  });
});

describe("invalidAllowlistEntries", () => {
  it("passes ordinary addresses", () => {
    expect(invalidAllowlistEntries("a@x.com, b.c@sub.district.k12.il.us")).toEqual([]);
  });

  it("names the entries that are not addresses", () => {
    expect(invalidAllowlistEntries("a@x.com, notanemail, b@")).toEqual([
      "notanemail",
      "b@",
    ]);
  });

  it("accepts an empty list", () => {
    expect(invalidAllowlistEntries("")).toEqual([]);
  });
});
