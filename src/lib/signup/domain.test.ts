import { describe, it, expect } from "vitest";
import {
  emailDomain,
  isPersonalEmailDomain,
  normalizeEmailDomain,
  parseEmailDomainList,
} from "./domain";

describe("emailDomain", () => {
  it("takes the part after the last @, lowercased", () => {
    expect(emailDomain("Secretary@D901.org")).toBe("d901.org");
    expect(emailDomain("odd@name@d901.org")).toBe("d901.org");
  });

  it("refuses anything that is not a routable domain", () => {
    for (const bad of ["", "no-at-sign", "@d901.org", "sam@", "sam@localhost", "sam@d1 15.org"]) {
      expect(emailDomain(bad)).toBeNull();
    }
  });
});

describe("isPersonalEmailDomain", () => {
  it("recognises the common consumer providers", () => {
    // Claiming one of these for the first district that used it would lock out
    // every other district in the country.
    for (const d of ["gmail.com", "yahoo.com", "outlook.com", "icloud.com", "comcast.net"]) {
      expect(isPersonalEmailDomain(d)).toBe(true);
    }
  });

  it("treats a district domain as claimable", () => {
    for (const d of ["d901.org", "lincolnhs.example", "cusd300.org"]) {
      expect(isPersonalEmailDomain(d)).toBe(false);
    }
  });
});

/**
 * This one reads a field a platform admin filled in by hand, so the shapes it
 * has to survive are the shapes people actually paste — not the canonical one.
 * A "that does not look like a domain" on a pasted address is how an admin
 * concludes the county-rate feature is broken.
 */
describe("normalizeEmailDomain", () => {
  it("takes a bare domain as-is", () => {
    expect(normalizeEmailDomain("d901.org")).toBe("d901.org");
  });

  it("accepts the shapes a person actually types", () => {
    expect(normalizeEmailDomain("@d901.org")).toBe("d901.org");
    expect(normalizeEmailDomain("secretary@d901.org")).toBe("d901.org");
    expect(normalizeEmailDomain("  D901.ORG  ")).toBe("d901.org");
    expect(normalizeEmailDomain("https://www.d901.org/")).toBe("d901.org");
    expect(normalizeEmailDomain("http://d901.org/contact?x=1")).toBe("d901.org");
    expect(normalizeEmailDomain("d901.org.")).toBe("d901.org");
    expect(normalizeEmailDomain("d901.org:443")).toBe("d901.org");
  });

  it("keeps a multi-label district domain intact", () => {
    expect(normalizeEmailDomain("board@schools.k12.il.us")).toBe("schools.k12.il.us");
  });

  /* `www.` is a web host; nobody's mail is at @www.d901.org. */
  it("strips a leading www", () => {
    expect(normalizeEmailDomain("www.d901.org")).toBe("d901.org");
  });

  it("rejects anything without a routable domain in it", () => {
    expect(normalizeEmailDomain("")).toBeNull();
    expect(normalizeEmailDomain("   ")).toBeNull();
    expect(normalizeEmailDomain("localhost")).toBeNull();
    expect(normalizeEmailDomain("d901")).toBeNull();
    expect(normalizeEmailDomain("@")).toBeNull();
    expect(normalizeEmailDomain("two words.org")).toBeNull();
    expect(normalizeEmailDomain("under_score.org")).toBeNull();
    expect(normalizeEmailDomain("-leading.org")).toBeNull();
    expect(normalizeEmailDomain("trailing-.org")).toBeNull();
    expect(normalizeEmailDomain("a".repeat(254) + ".org")).toBeNull();
  });

  /* The output is fed straight to isPersonalEmailDomain, whose set is keyed on
   * the bare lowercase domain — so a pasted personal address has to normalize
   * to exactly that or the refusal silently stops working. */
  it("normalizes a pasted personal address into something the refusal list matches", () => {
    const domain = normalizeEmailDomain("someone@Gmail.com");
    expect(domain).toBe("gmail.com");
    expect(isPersonalEmailDomain(domain as string)).toBe(true);
  });
});

/**
 * What gets pasted here is a county's roster out of a mail client or a
 * spreadsheet, so the shapes below are the requirement, not edge cases.
 */
describe("parseEmailDomainList", () => {
  it("reads one address", () => {
    expect(parseEmailDomainList("jane@d901.org").domains).toEqual(["d901.org"]);
  });

  it("splits on commas, semicolons, newlines and spaces alike", () => {
    expect(parseEmailDomainList("a@one.org, b@two.org").domains).toEqual(["one.org", "two.org"]);
    expect(parseEmailDomainList("a@one.org; b@two.org").domains).toEqual(["one.org", "two.org"]);
    expect(parseEmailDomainList("a@one.org\nb@two.org").domains).toEqual(["one.org", "two.org"]);
    expect(parseEmailDomainList("a@one.org b@two.org").domains).toEqual(["one.org", "two.org"]);
  });

  /* The shape a mail client puts on the clipboard. */
  it("reads addresses out of Name <address> pairs without complaining about the names", () => {
    const result = parseEmailDomainList("Jane Doe <jane@d901.org>, Bob Smith <bob@oakridge-hs.org>");
    expect(result.domains).toEqual(["d901.org", "oakridge-hs.org"]);
    expect(result.invalid).toEqual([]);
  });

  /* The main event: a district's whole staff list is ONE domain, and the
   * report has to say one rather than forty. */
  it("collapses many addresses at one district to a single domain", () => {
    const roster = ["a@d901.org", "b@d901.org", "c@d901.org", "d@D901.ORG"].join("\n");
    expect(parseEmailDomainList(roster).domains).toEqual(["d901.org"]);
  });

  it("keeps the order they were pasted in", () => {
    expect(parseEmailDomainList("z@zeta.org\na@alpha.org\nz2@zeta.org").domains).toEqual([
      "zeta.org",
      "alpha.org",
    ]);
  });

  it("takes bare domains and URLs mixed in with addresses", () => {
    const result = parseEmailDomainList("d901.org, jane@oakridge-hs.org, https://www.third.org/");
    expect(result.domains).toEqual(["d901.org", "oakridge-hs.org", "third.org"]);
  });

  it("tolerates trailing punctuation and quotes", () => {
    expect(parseEmailDomainList('"jane@d901.org",').domains).toEqual(["d901.org"]);
    expect(parseEmailDomainList("jane@d901.org.").domains).toEqual(["d901.org"]);
  });

  /* Reported only when the token was evidently meant to be an address. An
   * administrator told "could not read: Jane, Doe" learns only that the box is
   * fussy, and stops reading the report that also names a real conflict. */
  it("reports a malformed address but stays silent about bare words", () => {
    const result = parseEmailDomainList("Jane Doe not-a-domain jane@@broken");
    expect(result.domains).toEqual([]);
    expect(result.invalid).toEqual(["jane@@broken"]);
  });

  it("does not report the same bad token twice", () => {
    expect(parseEmailDomainList("bad@@x bad@@x").invalid).toEqual(["bad@@x"]);
  });

  it("reads nothing out of an empty or blank paste", () => {
    expect(parseEmailDomainList("")).toEqual({ domains: [], invalid: [] });
    expect(parseEmailDomainList("   \n\n  ")).toEqual({ domains: [], invalid: [] });
  });
});
