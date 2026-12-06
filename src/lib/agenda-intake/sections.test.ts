import { describe, expect, it } from "vitest";
import { fallbackSection, matchSection } from "./sections";

// The matcher only needs a title; the extra fields are what a real section row
// carries, so the tests read `.id` off the result the way the caller does.
const section = (id: string, title: string, isPrivate = false) => ({
  id,
  title,
  isPrivate,
});

const AGENDA = [
  section("1", "1. Call to Order"),
  section("2", "4. Consent Agenda"),
  section("3", "5. Discussion Items"),
  section("4", "6. New Business"),
];

describe("matchSection", () => {
  it("matches the section a sender named, ignoring numbering", () => {
    expect(matchSection("Discussion", AGENDA)?.section.id).toBe("3");
    expect(matchSection("consent", AGENDA)?.section.id).toBe("2");
    expect(matchSection("new business", AGENDA)?.section.id).toBe("4");
  });

  it("matches on the district's own full title", () => {
    const match = matchSection("Discussion Items", AGENDA);
    expect(match?.section.id).toBe("3");
    expect(match?.tier).toBe("exact");
  });

  it("matches a hint that is the start of the district's own title", () => {
    const sections = [section("1", "Consent Agenda"), section("2", "Student Achievement Report")];
    const match = matchSection("student achievement", sections);
    expect(match?.section.id).toBe("2");
    expect(match?.tier).toBe("prefix");
  });

  it("matches on shared content words when nothing else does", () => {
    const sections = [section("1", "Consent Agenda"), section("2", "Student Achievement Report")];
    const match = matchSection("achievement data for students", sections);
    expect(match?.section.id).toBe("2");
    expect(match?.tier).toBe("overlap");
  });

  it("refuses to guess between two equally good candidates", () => {
    // "Board" is in both titles and nothing distinguishes them. A coin flip
    // would put the item somewhere the sender did not ask for and could not
    // predict; nothing here means the fallback section, which is visible.
    const ambiguous = [section("1", "Board Reports"), section("2", "Board Committees")];
    expect(matchSection("board", ambiguous)).toBeNull();
  });

  it("refuses a hint that is nothing but stopwords", () => {
    // "items" is a substring of "Old Business Items", so the contains tier
    // would happily land there — for no reason the sender would recognise.
    const sections = [section("1", "New Business"), section("2", "Old Business Items")];
    expect(matchSection("items", sections)).toBeNull();
    expect(matchSection("the section", sections)).toBeNull();
  });

  it("returns null for no hint, no candidates, or no overlap", () => {
    expect(matchSection(null, AGENDA)).toBeNull();
    expect(matchSection("Discussion", [])).toBeNull();
    expect(matchSection("transportation contract", AGENDA)).toBeNull();
  });
});

describe("fallbackSection", () => {
  it("prefers the district's configured landing section", () => {
    expect(fallbackSection("New Business", AGENDA)?.id).toBe("4");
  });

  it("falls back to the last writable section when none is configured", () => {
    expect(fallbackSection(null, AGENDA)?.id).toBe("4");
    expect(fallbackSection("Nonexistent Section", AGENDA)?.id).toBe("4");
  });

  it("returns null when the sender may write to nothing", () => {
    expect(fallbackSection("New Business", [])).toBeNull();
  });
});
