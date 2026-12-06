import { describe, expect, it } from "vitest";
import {
  buildPlan,
  buildProposal,
  collectDates,
  MAX_DATES_PER_COMMAND,
  monthBounds,
  sanitiseParsedCommand,
  selectCandidateMeetings,
  formatTime,
  isIsoDate,
  matchItemMentionedInText,
  matchMeetingsByDate,
  matchSections,
  normaliseMeetingType,
  normaliseTime,
  weekBounds,
  type MeetingCandidate,
  type ResolveContext,
  type SectionCandidate,
} from "./resolve";
import type { ParsedCommand } from "./types";

/**
 * The resolver is the half of the command panel that is allowed to be sure of
 * anything. The model's output is a guess about words; everything that becomes
 * an id, a date, or a decision to write happens here, so this is where the
 * feature's correctness actually lives.
 *
 * The cases worth pinning down are the ones where being wrong is expensive:
 * writing to the wrong meeting, resolving a date to the wrong day, or filling
 * a slot the user never actually specified.
 */

const MEETINGS: MeetingCandidate[] = [
  { id: "m-sep-01", title: "Regular Board Meeting", date: "2026-09-01", status: "DRAFT" },
  { id: "m-sep-03", title: "Special Board Meeting", date: "2026-09-03", status: "DRAFT" },
  { id: "m-sep-15", title: "Committee of the Whole", date: "2026-09-15", status: "PUBLISHED" },
];

const SECTIONS: SectionCandidate[] = [
  { id: "s-open", title: "Opening Business", meetingId: "m-sep-01" },
  { id: "s-disc", title: "Discussion", meetingId: "m-sep-01" },
  { id: "s-consent", title: "Consent Agenda", meetingId: "m-sep-01" },
];

function ctx(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return {
    meetings: MEETINGS,
    sectionsByMeeting: new Map([["m-sep-01", SECTIONS]]),
    defaults: { time: "19:00", location: "District Office" },
    ...overrides,
  };
}

function parsed(overrides: Partial<ParsedCommand> = {}): ParsedCommand {
  return { command: "create_meeting", ...overrides };
}

describe("isIsoDate", () => {
  it("accepts a real calendar day", () => {
    expect(isIsoDate("2026-09-01")).toBe(true);
  });

  it("rejects a well-formed string that is not a real day", () => {
    // The regex alone passes this; only the round-trip catches it. A February
    // 30th reaching the meetings table would be a row no calendar can render.
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
  });

  it("rejects non-strings and other formats", () => {
    expect(isIsoDate("9/1/2026")).toBe(false);
    expect(isIsoDate(null)).toBe(false);
    expect(isIsoDate(20260901)).toBe(false);
  });
});

describe("weekBounds", () => {
  it("runs Monday to Sunday around a midweek day", () => {
    // 2026-09-03 is a Thursday.
    expect(weekBounds("2026-09-03")).toEqual({ start: "2026-08-31", end: "2026-09-06" });
  });

  it("treats Sunday as the end of its week, not the start", () => {
    // 2026-09-06 is a Sunday. A Sunday-based week would put it with the days
    // that follow it, which is not how a district reads "next week".
    expect(weekBounds("2026-09-06")).toEqual({ start: "2026-08-31", end: "2026-09-06" });
  });
});

describe("matchMeetingsByDate", () => {
  it("returns the exact-date meeting alone", () => {
    expect(matchMeetingsByDate(MEETINGS, "2026-09-03").map((m) => m.id)).toEqual(["m-sep-03"]);
  });

  it("widens to the containing week when nothing falls on the date", () => {
    // The interpreter returns a Monday for "next week"; both meetings in that
    // week are candidates and neither may be picked silently.
    expect(matchMeetingsByDate(MEETINGS, "2026-08-31").map((m) => m.id)).toEqual([
      "m-sep-01",
      "m-sep-03",
    ]);
  });

  it("returns nothing when the week is empty", () => {
    expect(matchMeetingsByDate(MEETINGS, "2026-10-05")).toEqual([]);
  });
});

describe("matchSections", () => {
  it("matches an exact title case-insensitively", () => {
    expect(matchSections(SECTIONS, "discussion").map((s) => s.id)).toEqual(["s-disc"]);
  });

  it("prefers an exact title over a longer one that contains it", () => {
    const withTie: SectionCandidate[] = [
      ...SECTIONS,
      { id: "s-disc-items", title: "Discussion Items", meetingId: "m-sep-01" },
    ];
    expect(matchSections(withTie, "discussion").map((s) => s.id)).toEqual(["s-disc"]);
  });

  it("returns every member of a tie rather than choosing", () => {
    const ambiguous: SectionCandidate[] = [
      { id: "a", title: "Discussion — Facilities", meetingId: "m-sep-01" },
      { id: "b", title: "Discussion — Personnel", meetingId: "m-sep-01" },
    ];
    expect(matchSections(ambiguous, "discussion").map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("falls through filler words to content words", () => {
    const wordy: SectionCandidate[] = [
      { id: "x", title: "Items for Discussion", meetingId: "m-sep-01" },
    ];
    expect(matchSections(wordy, "discussion").map((s) => s.id)).toEqual(["x"]);
  });

  it("matches nothing for a name with no overlap", () => {
    expect(matchSections(SECTIONS, "transportation")).toEqual([]);
  });

  it("folds plurals through the shared stemmer", () => {
    // The district writes "Discussion Items"; the user types "discussions".
    // Both sides go through the help ranker's stemWord, so they meet.
    const stemmed: SectionCandidate[] = [
      { id: "d", title: "Discussion Items", meetingId: "m-sep-01" },
    ];
    expect(matchSections(stemmed, "discussions").map((s) => s.id)).toEqual(["d"]);
    expect(matchSections(stemmed, "consent agendas")).toEqual([]);
  });

  it("does not stretch to a different part of speech", () => {
    // stemWord folds plurals and -ing/-ed, not -ion, so "discussing" does not
    // reach "Discussion". Deliberately left alone: the miss costs one "which
    // section?" prompt, and a stemmer aggressive enough to bridge it starts
    // merging headings a district means to keep apart.
    const stemmed: SectionCandidate[] = [
      { id: "d", title: "Discussion Items", meetingId: "m-sep-01" },
    ];
    expect(matchSections(stemmed, "discussing")).toEqual([]);
  });

  it("prefers a section matching every word over one sharing a single word", () => {
    const overlapping: SectionCandidate[] = [
      { id: "agree", title: "Custodial Agreement", meetingId: "m-sep-01" },
      { id: "other", title: "Custodial Staffing", meetingId: "m-sep-01" },
    ];
    // "custodial" alone would tie these; "custodial agreements" should not.
    expect(matchSections(overlapping, "custodial agreements").map((s) => s.id)).toEqual([
      "agree",
    ]);
    expect(matchSections(overlapping, "custodial").map((s) => s.id)).toEqual([
      "agree",
      "other",
    ]);
  });
});

describe("matchItemMentionedInText", () => {
  const ITEMS = [
    { id: "i-budget", title: "Budget Report" },
    { id: "i-roof", title: "Roof Replacement" },
  ];

  it("matches an item title mentioned verbatim in a full sentence", () => {
    expect(
      matchItemMentionedInText(ITEMS, "add an attachment to the budget report")
    ).toEqual({ id: "i-budget", title: "Budget Report" });
  });

  it("is case-insensitive", () => {
    expect(
      matchItemMentionedInText(ITEMS, "ADD A FILE TO BUDGET REPORT PLEASE")
    ).toEqual({ id: "i-budget", title: "Budget Report" });
  });

  it("does not guess when two titles both appear", () => {
    const ambiguous = [
      ...ITEMS,
      { id: "i-budget-2026", title: "Budget Report 2026" },
    ];
    // Both "Budget Report" and "Budget Report 2026" are substrings of the
    // sentence below — don't pick one.
    expect(
      matchItemMentionedInText(ambiguous, "attach a file to the budget report 2026")
    ).toBeNull();
  });

  it("returns null when nothing is mentioned", () => {
    expect(matchItemMentionedInText(ITEMS, "schedule a meeting for next week")).toBeNull();
  });

  it("ignores titles too short to trust as a substring hit", () => {
    const short = [{ id: "i-ai", title: "AI" }];
    expect(matchItemMentionedInText(short, "add an item about ai policy")).toBeNull();
  });

  it("strips the stored letter prefix before matching and returning", () => {
    // Real agenda item titles carry a computed prefix ("A. Budget Report") —
    // nobody dictating a sentence says the letter out loud.
    const prefixed = [{ id: "i-budget", title: "C. Budget Report" }];
    expect(
      matchItemMentionedInText(prefixed, "attach a document to the budget report")
    ).toEqual({ id: "i-budget", title: "Budget Report" });
  });
});

describe("normaliseTime", () => {
  it("passes through 24-hour times", () => {
    expect(normaliseTime("19:00")).toBe("19:00");
    expect(normaliseTime("07:30")).toBe("07:30");
  });

  it("converts a 12-hour time", () => {
    expect(normaliseTime("7:00 pm")).toBe("19:00");
    expect(normaliseTime("12:00 am")).toBe("00:00");
    expect(normaliseTime("12:00 pm")).toBe("12:00");
  });

  it("drops anything it cannot pin down, rather than guessing", () => {
    // A dropped time falls back to the district default. A guessed one becomes
    // the time printed on a public notice.
    expect(normaliseTime("evening")).toBe(null);
    expect(normaliseTime("25:00")).toBe(null);
    expect(normaliseTime("7:75")).toBe(null);
    expect(normaliseTime(null)).toBe(null);
  });
});

describe("formatTime", () => {
  it("renders 24-hour times for a reader", () => {
    expect(formatTime("19:00")).toBe("7:00 PM");
    expect(formatTime("00:30")).toBe("12:30 AM");
  });

  it("leaves a district's free-text time alone", () => {
    expect(formatTime("Immediately following")).toBe("Immediately following");
  });
});

describe("normaliseMeetingType", () => {
  it("accepts the enum in any casing or spacing", () => {
    expect(normaliseMeetingType("special")).toBe("SPECIAL");
    expect(normaliseMeetingType("committee of the whole")).toBe("COMMITTEE_OF_THE_WHOLE");
  });

  it("rejects a type the enum does not have", () => {
    expect(normaliseMeetingType("emergency")).toBe(null);
  });
});

describe("buildProposal — create_meeting", () => {
  it("fills district defaults and spells the date out for confirmation", () => {
    const proposal = buildProposal(
      parsed({ command: "create_meeting", meetingDate: "2026-09-08" }),
      ctx()
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args).toEqual({
      title: "Regular Board Meeting",
      // A list even for one date, so the executor has a single path and a
      // second date can never be dropped on the way through.
      dates: ["2026-09-08"],
      time: "19:00",
      location: "District Office",
      meetingType: "REGULAR",
    });
    // The full weekday and year are what let a reader catch a mis-parsed
    // "next Tuesday" before it becomes a row.
    expect(proposal.summary).toContain("Tuesday, September 8, 2026");
  });

  it("asks for a date rather than assuming one", () => {
    const proposal = buildProposal(parsed({ command: "create_meeting" }), ctx());
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.field).toBe("date");
  });

  it("asks for a location when the district has no default", () => {
    const proposal = buildProposal(
      parsed({ command: "create_meeting", meetingDate: "2026-09-08" }),
      ctx({ defaults: { time: "19:00", location: "" } })
    );
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.field).toBe("location");
  });

  it("titles the meeting after its type when none was given", () => {
    const proposal = buildProposal(
      parsed({ command: "create_meeting", meetingDate: "2026-09-08", meetingType: "SPECIAL" }),
      ctx()
    );
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps[0].args.title).toBe("Special Board Meeting");
    expect(proposal.steps[0].args.meetingType).toBe("SPECIAL");
  });

  it("carries an answer from a previous turn instead of re-asking", () => {
    const proposal = buildProposal(
      parsed({ command: "create_meeting" }),
      ctx({ prior: { date: "2026-09-08" } })
    );
    expect(proposal.kind).toBe("ready");
  });
});

describe("buildProposal — add_item", () => {
  it("resolves a meeting and a section from words alone", () => {
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-09-01",
        sectionName: "discussion",
        title: "Custodial agreements",
      }),
      ctx()
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args).toEqual({
      meetingId: "m-sep-01",
      sectionId: "s-disc",
      title: "Custodial agreements",
    });
  });

  it("asks which meeting when a week holds more than one", () => {
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-08-31",
        sectionName: "discussion",
        title: "Custodial agreements",
      }),
      ctx()
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.field).toBe("meetingId");
    expect(proposal.options.map((o) => o.value)).toEqual(["m-sep-01", "m-sep-03"]);
  });

  it("accepts the answer to that question on the next turn", () => {
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-08-31",
        sectionName: "discussion",
        title: "Custodial agreements",
      }),
      ctx({ prior: { meetingId: "m-sep-01", title: "Custodial agreements" } })
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args.sectionId).toBe("s-disc");
  });

  it("offers the sections rather than guessing when the name matches none", () => {
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-09-01",
        sectionName: "transportation",
        title: "Bus routes",
      }),
      ctx()
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.field).toBe("sectionId");
    expect(proposal.options).toHaveLength(3);
  });

  it("asks for a title rather than inventing one", () => {
    const proposal = buildProposal(
      parsed({ command: "add_item", meetingDate: "2026-09-01", sectionName: "discussion" }),
      ctx()
    );
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.field).toBe("title");
  });

  it("says so when there is no meeting to add to at all", () => {
    const proposal = buildProposal(
      parsed({ command: "add_item", sectionName: "discussion", title: "Anything" }),
      ctx({ meetings: [], sectionsByMeeting: new Map() })
    );
    expect(proposal.kind).toBe("needs_input");
  });

  it("never resolves to a meeting outside the candidates it was given", () => {
    // The candidate list is the caller's privacy-filtered slice, so this is the
    // property that keeps a command off a meeting the user cannot see.
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-09-15",
        sectionName: "discussion",
        title: "Anything",
      }),
      ctx({ meetings: [MEETINGS[0]], sectionsByMeeting: new Map([["m-sep-01", SECTIONS]]) })
    );
    if (proposal.kind === "ready") {
      expect(proposal.steps[0].args.meetingId).toBe("m-sep-01");
    } else {
      expect(["choose", "needs_input"]).toContain(proposal.kind);
    }
  });
});

describe("buildProposal — add_section", () => {
  it("uses the section name as the title when no title was parsed", () => {
    const proposal = buildProposal(
      parsed({ command: "add_section", meetingDate: "2026-09-01", sectionName: "Personnel" }),
      ctx()
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args).toEqual({ meetingId: "m-sep-01", title: "Personnel" });
  });
});

describe("buildProposal — unknown", () => {
  it("passes the model's own explanation through", () => {
    const proposal = buildProposal(
      { command: "unknown", reply: "I can create meetings and add agenda items." },
      ctx()
    );
    expect(proposal.kind).toBe("unknown");
    if (proposal.kind !== "unknown") return;
    expect(proposal.message).toBe("I can create meetings and add agenda items.");
  });

  it("falls back to its own wording when the model gave none", () => {
    const proposal = buildProposal({ command: "unknown" }, ctx());
    expect(proposal.kind).toBe("unknown");
    if (proposal.kind !== "unknown") return;
    expect(proposal.message.length).toBeGreaterThan(0);
  });
});

describe("sanitiseParsedCommand", () => {
  const ALL = new Set(["create_meeting", "add_section", "add_item"]);

  it("keeps a reading the caller may run", () => {
    const result = sanitiseParsedCommand(
      { command: "add_item", title: "Custodial agreements", sectionName: "discussion" },
      ALL
    );
    expect(result?.command).toBe("add_item");
    expect(result?.sectionName).toBe("discussion");
  });

  it("refuses a command outside the caller's verb set", () => {
    // The echo is browser-supplied, so it must not be able to widen what this
    // user can reach by naming a verb they were never offered.
    expect(sanitiseParsedCommand({ command: "create_meeting" }, new Set(["add_item"]))).toBe(null);
    expect(sanitiseParsedCommand({ command: "unknown" }, ALL)).toBe(null);
    expect(sanitiseParsedCommand({ command: "drop_table" }, ALL)).toBe(null);
  });

  it("scrubs fields through the same normalisers as model output", () => {
    const result = sanitiseParsedCommand(
      {
        command: "create_meeting",
        meetingDate: "2026-02-30",
        time: "half seven",
        meetingType: "EMERGENCY",
      },
      ALL
    );
    expect(result?.meetingDate).toBe(null);
    expect(result?.time).toBe(null);
    expect(result?.meetingType).toBe(null);
  });

  it("refuses anything that is not an object", () => {
    expect(sanitiseParsedCommand(null, ALL)).toBe(null);
    expect(sanitiseParsedCommand("add_item", ALL)).toBe(null);
    expect(sanitiseParsedCommand([{ command: "add_item" }], ALL)).toBe(null);
  });
});

describe("selectCandidateMeetings", () => {
  /**
   * Reproduces the production failure this helper exists for. getAllMeetings()
   * is ordered ascending, so a district with years of archive handed the panel
   * its OLDEST meetings — "add an item to the October meeting" was answered
   * with a list from a June three years gone, and every upcoming agenda was
   * absent rather than merely unranked.
   */
  const ARCHIVE: MeetingCandidate[] = [
    { id: "old-1", title: "Regular Board Meeting", date: "2023-06-14", status: "PUBLISHED" },
    { id: "old-2", title: "Special Board Meeting", date: "2023-07-07", status: "PUBLISHED" },
    { id: "old-3", title: "School Board Meeting", date: "2023-08-16", status: "PUBLISHED" },
    { id: "recent", title: "Regular Meeting", date: "2026-08-25", status: "PUBLISHED" },
    { id: "sep-08", title: "Committee of the Whole", date: "2026-09-08", status: "DRAFT" },
    { id: "sep-22", title: "Regular Meeting", date: "2026-09-22", status: "DRAFT" },
    { id: "oct-05", title: "Regular Meeting", date: "2026-10-05", status: "DRAFT" },
  ];

  it("keeps the upcoming meetings, not the oldest rows in the archive", () => {
    const picked = selectCandidateMeetings(ARCHIVE, "2026-08-29").map((m) => m.id);
    expect(picked).toContain("sep-08");
    expect(picked).toContain("sep-22");
    expect(picked).toContain("oct-05");
  });

  it("puts upcoming meetings ahead of past ones", () => {
    // The fallback "which meeting?" list renders in this order, so the ones a
    // command can actually still change belong at the top.
    const picked = selectCandidateMeetings(ARCHIVE, "2026-08-29").map((m) => m.id);
    expect(picked.slice(0, 3)).toEqual(["sep-08", "sep-22", "oct-05"]);
  });

  it("keeps a few recent past meetings within reach", () => {
    const picked = selectCandidateMeetings(ARCHIVE, "2026-08-29").map((m) => m.id);
    expect(picked).toContain("recent");
  });

  it("drops the far archive when the cap binds, keeping the nearest past", () => {
    const picked = selectCandidateMeetings(ARCHIVE, "2026-08-29", {
      maxUpcoming: 16,
      maxPast: 1,
    }).map((m) => m.id);
    expect(picked).toContain("recent");
    expect(picked).not.toContain("old-1");
  });

  it("still answers when every meeting is in the past", () => {
    const picked = selectCandidateMeetings(ARCHIVE, "2030-01-01").map((m) => m.id);
    expect(picked.length).toBeGreaterThan(0);
    // Most recent first.
    expect(picked[0]).toBe("oct-05");
  });
});

describe("monthBounds", () => {
  it("spans the whole calendar month", () => {
    expect(monthBounds("2026-10-05")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
  });

  it("handles a short month and a leap February", () => {
    expect(monthBounds("2026-09-15")).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(monthBounds("2028-02-10")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  });
});

describe("matchMeetingsByDate — granularity", () => {
  const OCT: MeetingCandidate[] = [
    { id: "sep-29", title: "Regular Meeting", date: "2026-09-29", status: "DRAFT" },
    { id: "oct-05", title: "Regular Meeting", date: "2026-10-05", status: "DRAFT" },
  ];

  it("matches the whole month for a month reference", () => {
    // "the October meeting". Anchored at the 1st, whose *week* runs back into
    // September — the case that made this field necessary.
    expect(matchMeetingsByDate(OCT, "2026-10-01", "month").map((m) => m.id)).toEqual([
      "oct-05",
    ]);
  });

  it("does not let a month reference reach the previous month", () => {
    expect(matchMeetingsByDate(OCT, "2026-10-01", "month").map((m) => m.id)).not.toContain(
      "sep-29"
    );
  });

  it("would have matched September without the granularity", () => {
    // Documents the old behaviour precisely, so a regression is legible: the
    // week containing 2026-10-01 starts 2026-09-28.
    expect(matchMeetingsByDate(OCT, "2026-10-01").map((m) => m.id)).toContain("sep-29");
  });

  it("matches only that week for a week reference", () => {
    expect(matchMeetingsByDate(OCT, "2026-09-28", "week").map((m) => m.id)).toEqual([
      "sep-29",
    ]);
  });

  it("matches the exact day for a day reference", () => {
    expect(matchMeetingsByDate(OCT, "2026-10-05", "day").map((m) => m.id)).toEqual(["oct-05"]);
  });
});

describe("buildProposal — month reference", () => {
  it("resolves \"the October meeting\" to the meeting in October", () => {
    const october: MeetingCandidate[] = [
      { id: "sep-29", title: "Regular Meeting", date: "2026-09-29", status: "DRAFT" },
      { id: "oct-05", title: "Regular Meeting", date: "2026-10-05", status: "DRAFT" },
    ];
    const proposal = buildProposal(
      {
        command: "add_item",
        title: "Test",
        meetingDate: "2026-10-01",
        meetingDateGranularity: "month",
        sectionName: "discussion",
      },
      ctx({
        meetings: october,
        sectionsByMeeting: new Map([
          ["oct-05", [{ id: "s-disc", title: "Discussion", meetingId: "oct-05" }]],
        ]),
      })
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args.meetingId).toBe("oct-05");
    expect(proposal.steps[0].args.sectionId).toBe("s-disc");
  });
});

describe("collectDates", () => {
  it("keeps every date, sorted and deduplicated", () => {
    expect(collectDates("2026-12-25", ["2027-03-14", "2027-01-10", "2026-12-25"])).toEqual([
      "2026-12-25",
      "2027-01-10",
      "2027-03-14",
    ]);
  });

  it("drops entries that are not real calendar days", () => {
    expect(collectDates("2026-12-25", ["not-a-date", "2026-02-30", 7])).toEqual([
      "2026-12-25",
    ]);
  });

  it("caps a runaway list", () => {
    const many = Array.from({ length: 40 }, (_, i) => `2027-01-${String(i % 28 + 1).padStart(2, "0")}`);
    expect(collectDates(null, many).length).toBeLessThanOrEqual(MAX_DATES_PER_COMMAND);
  });

  it("merges dates carried from an earlier turn", () => {
    expect(collectDates("2027-01-10", null, ["2026-12-25"])).toEqual([
      "2026-12-25",
      "2027-01-10",
    ]);
  });
});

describe("buildProposal — several dates in one sentence", () => {
  /**
   * The reported case: "create a meeting on December 25, January 10 and March
   * 14". A single-date schema kept the first and dropped the rest, and the
   * confirmation card then stated something true about December in a way that
   * implied the whole request had been understood — the reader had no way to
   * notice two meetings were never going to exist.
   */
  const THREE: ParsedCommand = {
    command: "create_meeting",
    meetingDate: "2026-12-25",
    meetingDateGranularity: "day",
    extraDates: ["2027-01-10", "2027-03-14"],
  };

  it("carries every date into the proposal", () => {
    const proposal = buildProposal(THREE, ctx());
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args.dates).toEqual(["2026-12-25", "2027-01-10", "2027-03-14"]);
  });

  it("names every date in the confirmation, not just the first", () => {
    // This is the assertion that would have caught the original bug: the card
    // is the only thing standing between a three-date request and one meeting.
    const proposal = buildProposal(THREE, ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.summary).toContain("December 25, 2026");
    expect(proposal.summary).toContain("January 10, 2027");
    expect(proposal.summary).toContain("March 14, 2027");
  });

  it("says how many it is about to create, on the button too", () => {
    const proposal = buildProposal(THREE, ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.summary).toContain("3 meetings");
    expect(proposal.confirmLabel).toBe("Create 3 meetings");
  });

  it("still reads naturally for a single date", () => {
    const proposal = buildProposal(
      { command: "create_meeting", meetingDate: "2026-12-25", meetingDateGranularity: "day" },
      ctx()
    );
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.confirmLabel).toBe("Create meeting");
    expect(proposal.summary).not.toContain("1 meetings");
  });

  it("refuses to guess which meeting when adding an item to several", () => {
    // add_item targets exactly one meeting. Quietly using the first would be
    // the same silent truncation in a different verb.
    const proposal = buildProposal(
      {
        command: "add_item",
        title: "Test",
        meetingDate: "2026-09-01",
        extraDates: ["2026-09-03"],
        sectionName: "discussion",
      },
      ctx()
    );
    expect(proposal.kind).toBe("unknown");
    if (proposal.kind !== "unknown") return;
    expect(proposal.message).toContain("one meeting at a time");
  });
});

describe("a sentence asking for two different things", () => {
  /**
   * "create a meeting on December 5 and add a section called action" is two
   * actions, and the schema holds one. The model returns the first plus an
   * extraRequest; what must never happen is the first being confirmed as
   * though it were the whole sentence.
   */
  it("says what it is not doing, beside what it is", () => {
    const proposal = buildProposal(
      {
        command: "create_meeting",
        meetingDate: "2026-12-05",
        meetingDateGranularity: "day",
        extraRequest: "add a section called action",
      },
      ctx()
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    // The action still happens — this is a note, not a refusal.
    expect(proposal.steps[0].args.dates).toEqual(["2026-12-05"]);
    expect(proposal.note).toContain("add a section called action");
  });

  it("carries the note on a clarifying question too", () => {
    const proposal = buildProposal(
      {
        command: "add_item",
        meetingDate: "2026-09-01",
        sectionName: "discussion",
        extraRequest: "and email the board about it",
      },
      ctx()
    );
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.note).toContain("email the board");
  });

  it("leaves the note off when the sentence asked for one thing", () => {
    const proposal = buildProposal(
      { command: "create_meeting", meetingDate: "2026-12-05" },
      ctx()
    );
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.note).toBeUndefined();
  });
});

describe("a named date that matches no meeting", () => {
  it("says the date missed rather than implying the list are matches", () => {
    // Asked about December 5th, offered September meetings. "Which meeting?"
    // over that list reads as though those ARE the December matches, and
    // picking one writes to the wrong agenda.
    const proposal = buildProposal(
      {
        command: "add_section",
        title: "Action",
        meetingDate: "2026-12-05",
        meetingDateGranularity: "day",
      },
      ctx()
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.question).toContain("December 5, 2026");
    expect(proposal.question).toContain("don't see a meeting");
  });

  it("still says which week when the ambiguity is a real one", () => {
    const proposal = buildProposal(
      { command: "add_section", title: "Action", meetingDate: "2026-08-31" },
      ctx()
    );
    if (proposal.kind !== "choose") throw new Error("expected choose");
    expect(proposal.question).toContain("more than one meeting that week");
  });
});

describe("buildPlan — chaining two actions", () => {
  /** "create a meeting on December 5 and add a section called action" */
  const CHAIN: ParsedCommand[] = [
    { command: "create_meeting", meetingDate: "2026-12-05", meetingDateGranularity: "day" },
    { command: "add_section", title: "Action" },
  ];

  it("offers both actions on one card", () => {
    const proposal = buildPlan(CHAIN, ctx());
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps).toHaveLength(2);
    expect(proposal.steps[0].command).toBe("create_meeting");
    expect(proposal.steps[1].command).toBe("add_section");
    expect(proposal.confirmLabel).toBe("Do all 2");
  });

  it("hangs the section off the meeting the first step will create", () => {
    // The id does not exist yet, so the step carries the dependency instead.
    // Nothing invents an id, and the plan is fully describable up front.
    const proposal = buildPlan(CHAIN, ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps[1].args.meetingFromStep).toBe(0);
    expect(proposal.steps[1].args.meetingId).toBeUndefined();
  });

  it("names both actions in the summary", () => {
    const proposal = buildPlan(CHAIN, ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.summary).toContain("December 5, 2026");
    expect(proposal.summary).toContain("Action");
  });

  it("does not chain when the second step names a different meeting", () => {
    // "…and add a section to the September meeting" is not the new one.
    const proposal = buildPlan(
      [
        { command: "create_meeting", meetingDate: "2026-12-05", meetingDateGranularity: "day" },
        { command: "add_section", title: "Action", meetingDate: "2026-09-01", meetingDateGranularity: "day" },
      ],
      ctx()
    );
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps[1].args.meetingFromStep).toBeUndefined();
    expect(proposal.steps[1].args.meetingId).toBe("m-sep-01");
  });

  it("falls back to the first step when a later one needs a question answered", () => {
    // Chaining is best-effort to OFFER, never best-effort to EXECUTE: a plan
    // is shown only when every step is settled.
    const proposal = buildPlan(
      [
        { command: "create_meeting", meetingDate: "2026-12-05" },
        { command: "add_item", title: "Something", sectionName: "nowhere" },
      ],
      ctx()
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps).toHaveLength(1);
    // …and says so rather than pretending the second half happened.
    expect(proposal.note).toBeTruthy();
  });

  it("refuses to guess which of several new meetings a section belongs to", () => {
    const proposal = buildPlan(
      [
        {
          command: "create_meeting",
          meetingDate: "2026-12-05",
          extraDates: ["2027-01-10"],
          meetingDateGranularity: "day",
        },
        { command: "add_section", title: "Action" },
      ],
      ctx()
    );
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps).toHaveLength(1);
    expect(proposal.note).toContain("which of those new meetings");
  });

  it("behaves exactly as before for a single action", () => {
    const proposal = buildPlan([CHAIN[0]], ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps).toHaveLength(1);
    expect(proposal.confirmLabel).toBe("Create meeting");
  });

  it("caps a runaway chain", () => {
    const many: ParsedCommand[] = Array.from({ length: 9 }, () => ({
      command: "create_meeting" as const,
      meetingDate: "2026-12-05",
    }));
    const proposal = buildPlan(many, ctx());
    if (proposal.kind !== "ready") throw new Error("expected ready");
    expect(proposal.steps.length).toBeLessThanOrEqual(4);
  });
});

describe("private sections are gated before the confirm button", () => {
  /**
   * A private section's title is visible to everyone, but only a role that can
   * view private content may put an item in one. Found by a scenario sweep: a
   * STAFF user was shown "Add Personnel matter under Closed Session" with a
   * working button, and only learned otherwise on click. Gating at the proposal
   * is the rule the design rests on — never ask someone to confirm something
   * they will then be refused.
   */
  const MIXED: SectionCandidate[] = [
    { id: "s-open", title: "Opening Business", meetingId: "m-sep-01" },
    { id: "s-closed", title: "Closed Session", meetingId: "m-sep-01", isPrivate: true },
  ];

  const withSections = (canUsePrivateSections: boolean) =>
    ctx({ sectionsByMeeting: new Map([["m-sep-01", MIXED]]), canUsePrivateSections });

  it("does not offer a private section to a role that cannot write there", () => {
    const proposal = buildProposal(
      { command: "add_item", title: "Personnel matter", sectionName: "closed session", meetingDate: "2026-09-01" },
      withSections(false)
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.options.map((o) => o.label)).not.toContain("Closed Session");
  });

  it("still offers it to a role that can", () => {
    const proposal = buildProposal(
      { command: "add_item", title: "Personnel matter", sectionName: "closed session", meetingDate: "2026-09-01" },
      withSections(true)
    );
    expect(proposal.kind).toBe("ready");
    if (proposal.kind !== "ready") return;
    expect(proposal.steps[0].args.sectionId).toBe("s-closed");
  });

  it("says there is nowhere to add when every section is private", () => {
    const proposal = buildProposal(
      { command: "add_item", title: "Anything", meetingDate: "2026-09-01" },
      ctx({
        sectionsByMeeting: new Map([["m-sep-01", [MIXED[1]]]]),
        canUsePrivateSections: false,
      })
    );
    expect(proposal.kind).toBe("needs_input");
  });
});

describe("a miss is reported at the granularity the sentence used", () => {
  it("names the month, not a day inside it", () => {
    // "the October meeting" answered with "I don't see a meeting on Thursday,
    // October 1st" puts a date in the user's mouth they never said.
    const proposal = buildProposal(
      {
        command: "add_item",
        title: "Something",
        meetingDate: "2026-10-01",
        meetingDateGranularity: "month",
      },
      ctx()
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.question).toContain("in **October 2026**");
    expect(proposal.question).not.toContain("October 1");
  });

  it("still names the day when the sentence named one", () => {
    const proposal = buildProposal(
      {
        command: "add_item",
        title: "Something",
        meetingDate: "2026-11-03",
        meetingDateGranularity: "day",
      },
      ctx()
    );
    if (proposal.kind !== "choose") throw new Error("expected choose");
    expect(proposal.question).toContain("November 3, 2026");
  });
});

/**
 * A card that stops to ask has to show what it is still holding.
 *
 * This is not decoration. The panel has already shipped one bug where the
 * answer to "which meeting?" was re-read as a bare option label and the rest of
 * the sentence was genuinely lost — and from the outside that looked exactly
 * like a working question. These assertions are the tripwire: if a future
 * change drops part of the reading before the question is asked, the echo goes
 * empty here rather than quietly in production.
 */
describe("what a question is holding", () => {
  it("echoes the item and the section while asking which meeting", () => {
    const proposal = buildProposal(
      parsed({
        command: "add_item",
        meetingDate: "2026-08-31",
        sectionName: "discussion",
        title: "Custodial agreements",
      }),
      ctx()
    );
    expect(proposal.kind).toBe("choose");
    if (proposal.kind !== "choose") return;
    expect(proposal.held).toContain("Custodial agreements");
    // The user's own word, not the section row it will match — the point of the
    // echo is to show what was heard, so "Discussion" here would be us showing
    // our own work back and calling it theirs.
    expect(proposal.held).toContain("discussion");
  });

  it("does not repeat the slot it is asking about", () => {
    const proposal = buildProposal(
      parsed({ command: "add_item", meetingDate: "2026-09-01", sectionName: "discussion" }),
      ctx()
    );
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    // Asking for the title, so the title is the one thing not echoed back.
    expect(proposal.field).toBe("title");
    expect(proposal.held).toContain("discussion");
    expect(proposal.held).not.toContain("called");
  });

  it("keeps every date while asking where the meeting is held", () => {
    const proposal = buildProposal(
      parsed({
        command: "create_meeting",
        meetingDate: "2026-12-05",
        extraDates: ["2027-01-10", "2027-03-14"],
      }),
      ctx({ defaults: { time: "19:00", location: "" } })
    );
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.field).toBe("location");
    expect(proposal.held).toContain("3 meetings");
  });

  it("says nothing when the sentence gave nothing else to hold", () => {
    const proposal = buildProposal(parsed({ command: "create_meeting" }), ctx());
    expect(proposal.kind).toBe("needs_input");
    if (proposal.kind !== "needs_input") return;
    expect(proposal.held).toBeUndefined();
  });
});
