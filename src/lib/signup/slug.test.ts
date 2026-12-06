import { describe, it, expect } from "vitest";
import { disambiguateSlug, sanitizeSlug, slugCandidates, slugShapeError } from "./slug";
import { MAX_TENANT_SLUG_LENGTH, RESERVED_PATHS, SLUG_RE } from "@/lib/auth-tenant";

describe("slugCandidates", () => {
  it("offers first word, initials-with-numbers, and first two words", () => {
    expect(slugCandidates("Highland Park 115")).toEqual(["highland", "hp115", "highland-park"]);
  });

  it("keeps a numeric word whole in the initials form", () => {
    // "cusd300", not "cusd3" — the number IS the district's name.
    expect(slugCandidates("Community Unit School District 300")).toContain("cusd300");
  });

  it("deduplicates when the rules collapse onto one answer", () => {
    // A one-word name makes all three rules identical; offering it three times
    // reads as a bug.
    expect(slugCandidates("Wheaton")).toEqual(["wheaton"]);
  });

  it("drops punctuation and accents rather than the letters carrying them", () => {
    expect(slugCandidates("Peña Blanca Schools")[0]).toBe("pena");
    expect(slugCandidates("St. Charles C.U.S.D. 303")[0]).toBe("st");
  });

  it("returns nothing for a name with no usable characters", () => {
    expect(slugCandidates("!!! ???")).toEqual([]);
    expect(slugCandidates("")).toEqual([]);
  });

  it("only ever emits slugs the proxy can route", () => {
    for (const name of [
      "Highland Park 115",
      "  --Leading Junk--  ",
      "O'Fallon Township HSD 203",
      "École Française",
    ]) {
      for (const slug of slugCandidates(name)) {
        expect(SLUG_RE.test(slug)).toBe(true);
        expect(slug.length).toBeLessThanOrEqual(MAX_TENANT_SLUG_LENGTH);
      }
    }
  });
});

describe("sanitizeSlug", () => {
  it("normalizes shape without inventing one", () => {
    expect(sanitizeSlug("Highland Park")).toBe("highland-park");
    expect(sanitizeSlug("--hp--115--")).toBe("hp-115");
    expect(sanitizeSlug("   ")).toBeNull();
  });

  it("never returns a slug over the length cap, or one ending in a hyphen", () => {
    const long = sanitizeSlug("a".repeat(80) + " district");
    expect(long).not.toBeNull();
    expect(long!.length).toBeLessThanOrEqual(MAX_TENANT_SLUG_LENGTH);
    expect(long!.endsWith("-")).toBe(false);
  });
});

describe("slugShapeError", () => {
  it("refuses reserved first-path segments", () => {
    // A district that claimed one of these would shadow the route in the proxy.
    for (const reserved of ["api", "signup", "admin", "archive"]) {
      expect(RESERVED_PATHS.has(reserved)).toBe(true);
      expect(slugShapeError(reserved)).not.toBeNull();
    }
  });

  it("accepts an ordinary slug", () => {
    expect(slugShapeError("hp115")).toBeNull();
  });

  it("refuses shapes the proxy cannot route", () => {
    expect(slugShapeError("-leading")).not.toBeNull();
    expect(slugShapeError("Upper")).not.toBeNull();
    expect(slugShapeError("a".repeat(MAX_TENANT_SLUG_LENGTH + 1))).not.toBeNull();
  });
});

describe("disambiguateSlug", () => {
  it("returns the candidate untouched when it is free", () => {
    expect(disambiguateSlug("highland", new Set())).toBe("highland");
  });

  it("suffixes past taken and reserved names alike", () => {
    expect(disambiguateSlug("highland", new Set(["highland"]))).toBe("highland-2");
    expect(disambiguateSlug("highland", new Set(["highland", "highland-2"]))).toBe("highland-3");
    // Reserved paths are unavailable even though no tenant holds them.
    expect(disambiguateSlug("archive", new Set())).toBe("archive-2");
  });

  it("keeps the suffixed form inside the length cap", () => {
    const stem = "a".repeat(MAX_TENANT_SLUG_LENGTH);
    const out = disambiguateSlug(stem, new Set([stem]));
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(MAX_TENANT_SLUG_LENGTH);
    expect(SLUG_RE.test(out!)).toBe(true);
  });

  it("gives up rather than looping forever", () => {
    const taken = new Set(["x"]);
    for (let n = 2; n < 100; n++) taken.add(`x-${n}`);
    expect(disambiguateSlug("x", taken)).toBeNull();
  });
});
