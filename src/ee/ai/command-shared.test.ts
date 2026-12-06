import { describe, expect, it } from "vitest";
import { buildCommandMessages, parseCommandOutput } from "./command-shared";

/**
 * The parser is the boundary between an untrusted string and a typed command.
 * Its job is not to be generous — it is to reduce anything it cannot verify to
 * null, so that a bad field becomes "not specified" (and picks up a district
 * default, or a question) rather than travelling on into a row.
 */

const ALL = new Set(["create_meeting", "add_section", "add_item"]);

describe("parseCommandOutput", () => {
  it("reads a well-formed answer", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "add_item",
        title: "Custodial agreements",
        meetingDate: "2026-09-08",
        meetingDateGranularity: "day",
        sectionName: "discussion",
        meetingType: null,
        time: null,
        location: null,
        reply: null,
      }),
      ALL
    );
    expect(result).toHaveLength(1);
    expect(result?.[0]).toEqual({
      command: "add_item",
      title: "Custodial agreements",
      meetingDate: "2026-09-08",
      meetingDateGranularity: "day",
      extraDates: null,
      extraRequest: null,
      sectionName: "discussion",
      meetingType: null,
      time: null,
      location: null,
      reply: null,
    });
  });

  it("strips code fences some providers add anyway", () => {
    const result = parseCommandOutput(
      '```json\n{"command":"create_meeting","meetingDate":"2026-09-08"}\n```',
      ALL
    );
    expect(result?.[0]?.command).toBe("create_meeting");
  });

  it("degrades a command outside the caller's verb set to unknown", () => {
    // This is what makes the role pre-filter real: naming a verb the caller was
    // not offered is indistinguishable from naming one that does not exist.
    const result = parseCommandOutput(
      JSON.stringify({ command: "create_meeting", meetingDate: "2026-09-08" }),
      new Set(["add_item"])
    );
    expect(result?.[0]?.command).toBe("unknown");
  });

  it("degrades an invented command to unknown", () => {
    const result = parseCommandOutput(
      JSON.stringify({ command: "delete_everything" }),
      ALL
    );
    expect(result?.[0]?.command).toBe("unknown");
  });

  it("drops a date that is not a real calendar day", () => {
    const result = parseCommandOutput(
      JSON.stringify({ command: "create_meeting", meetingDate: "2026-02-30" }),
      ALL
    );
    expect(result?.[0]?.meetingDate).toBe(null);
  });

  it("drops a time it cannot pin down", () => {
    const result = parseCommandOutput(
      JSON.stringify({ command: "create_meeting", meetingDate: "2026-09-08", time: "evening" }),
      ALL
    );
    expect(result?.[0]?.time).toBe(null);
  });

  it("drops a meeting type outside the enum", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "create_meeting",
        meetingDate: "2026-09-08",
        meetingType: "EMERGENCY",
      }),
      ALL
    );
    expect(result?.[0]?.meetingType).toBe(null);
  });

  it("keeps a month granularity, which decides how widely the date matches", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "add_item",
        title: "Test",
        meetingDate: "2026-10-01",
        meetingDateGranularity: "month",
      }),
      ALL
    );
    expect(result?.[0]?.meetingDateGranularity).toBe("month");
  });

  it("drops a granularity the enum does not have", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "add_item",
        meetingDate: "2026-10-01",
        meetingDateGranularity: "quarter",
      }),
      ALL
    );
    expect(result?.[0]?.meetingDateGranularity).toBe(null);
  });

  it("drops a granularity with no date to describe", () => {
    // On its own it says nothing, and a stray value would widen the match
    // rather than narrow it.
    const result = parseCommandOutput(
      JSON.stringify({ command: "add_item", meetingDateGranularity: "month" }),
      ALL
    );
    expect(result?.[0]?.meetingDateGranularity).toBe(null);
  });

  it("keeps every date a sentence named, not just the first", () => {
    // "create a meeting on December 25, January 10 and March 14". Dropping the
    // tail here is a meeting that silently never gets scheduled.
    const result = parseCommandOutput(
      JSON.stringify({
        command: "create_meeting",
        meetingDate: "2026-12-25",
        meetingDateGranularity: "day",
        extraDates: ["2027-01-10", "2027-03-14"],
      }),
      ALL
    );
    expect(result?.[0]?.extraDates).toEqual(["2027-01-10", "2027-03-14"]);
  });

  it("drops junk and duplicates from the extra dates", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "create_meeting",
        meetingDate: "2026-12-25",
        extraDates: ["2026-12-25", "2026-02-30", "soon", "2027-01-10"],
      }),
      ALL
    );
    expect(result?.[0]?.extraDates).toEqual(["2027-01-10"]);
  });

  it("keeps the second half of a compound request", () => {
    const result = parseCommandOutput(
      JSON.stringify({
        command: "create_meeting",
        meetingDate: "2026-12-05",
        extraRequest: "add a section called action",
      }),
      ALL
    );
    expect(result?.[0]?.extraRequest).toBe("add a section called action");
  });

  it("finds the reply whether the model put it on the envelope or the step", () => {
    // The prompt documents `reply` on the envelope but `command` inside a
    // step, so "set command to unknown and put a sentence in reply" reads as
    // one instruction about one object. Reading only the envelope dropped the
    // model's explanation and showed a generic fallback instead.
    const onStep = parseCommandOutput(
      JSON.stringify({ steps: [{ command: "unknown", reply: "I can't delete things." }] }),
      ALL
    );
    expect(onStep?.[0]?.reply).toBe("I can't delete things.");

    const onEnvelope = parseCommandOutput(
      JSON.stringify({ steps: [{ command: "unknown" }], reply: "I can't delete things." }),
      ALL
    );
    expect(onEnvelope?.[0]?.reply).toBe("I can't delete things.");
  });

  it("finds extraRequest at either level too", () => {
    const onStep = parseCommandOutput(
      JSON.stringify({
        steps: [{ command: "create_meeting", meetingDate: "2026-12-12", extraRequest: "email the board" }],
      }),
      ALL
    );
    expect(onStep?.[0]?.extraRequest).toBe("email the board");
  });

  it("prefers the envelope when both levels carry a reply", () => {
    const both = parseCommandOutput(
      JSON.stringify({ steps: [{ command: "unknown", reply: "step" }], reply: "envelope" }),
      ALL
    );
    expect(both?.[0]?.reply).toBe("envelope");
  });

  it("keeps the reply on an unknown so the panel can explain itself", () => {
    const result = parseCommandOutput(
      JSON.stringify({ command: "unknown", reply: "I can't read agendas, only change them." }),
      ALL
    );
    expect(result?.[0]).toEqual({
      command: "unknown",
      reply: "I can't read agendas, only change them.",
      extraRequest: null,
    });
  });

  it("returns null on output that is not usable JSON", () => {
    // Null is the caller's signal to say "I didn't understand", which is very
    // different from an empty command it might try to act on.
    expect(parseCommandOutput("Sure! I'll do that for you.", ALL)).toBe(null);
    expect(parseCommandOutput("", ALL)).toBe(null);
    expect(parseCommandOutput("[]", ALL)).toBe(null);
    expect(parseCommandOutput("null", ALL)).toBe(null);
  });
});

describe("buildCommandMessages", () => {
  const base = {
    utterance: "add an item to discussion next week called custodial agreements",
    verbs: [{ id: "add_item", hint: "Add an agenda item." }],
    today: "2026-08-29",
  };

  it("tells the model today's date and weekday", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("2026-08-29");
    expect(system).toContain("Saturday");
  });

  it("lists only the verbs the caller may run", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("add_item");
    expect(system).not.toContain("create_meeting");
  });

  it("keeps the district persona but appends the constraints after it", () => {
    const { system } = buildCommandMessages(base, "You are terse.");
    expect(system.startsWith("You are terse.")).toBe(true);
    // A district editing tone must not be able to remove the framing that says
    // the model does not act.
    expect(system).toContain("You do not perform actions");
  });

  it("puts the utterance last, after any history", () => {
    const { messages } = buildCommandMessages(
      { ...base, history: [{ role: "user", content: "earlier" }] },
      "persona"
    );
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({ role: "user", content: base.utterance });
  });

  it("shows the model how each verb is actually asked for", () => {
    const { system } = buildCommandMessages(
      {
        ...base,
        verbs: [
          {
            id: "add_item",
            hint: "Add an agenda item.",
            phrasings: ["put custodial agreements on next week's agenda"],
          },
        ],
      },
      "persona"
    );
    expect(system).toContain("Asked as:");
    expect(system).toContain("put custodial agreements on next week's agenda");
  });

  it("omits the Asked-as line for a verb with no phrasings", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).not.toContain("Asked as:");
  });

  it("tells the model the section list is for recognition, not correction", () => {
    // The resolver does the matching; the model returning a "corrected" title
    // it invented would defeat the tiered match entirely.
    const { system } = buildCommandMessages(
      { ...base, sectionTitles: ["Discussion"] },
      "persona"
    );
    expect(system).toContain("not to correct it");
  });

  it("asks the model for every date rather than the first", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("extraDates");
    expect(system).toContain("Never drop a date");
  });

  it("says which object the reply belongs to", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("TOP-LEVEL");
  });

  it("gives a rule for a date that cannot exist", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("February 30");
  });

  it("does not let the scheduled-dates hint override a stated date", () => {
    // The old wording ("prefer one of these dates") invited snapping "the
    // October meeting" onto a September date just because September was listed.
    const { system } = buildCommandMessages(
      { ...base, upcomingMeetingDates: ["2026-09-01"] },
      "persona"
    );
    expect(system).toContain("ONLY to settle a vague reference");
  });

  it("says a new section heading goes in title, not sectionName", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain('EXISTING section');
  });

  it("asks for one step per action rather than a single command", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain('"steps"');
    expect(system).toContain("one entry in \"steps\" per action");
  });

  it("still tells the model never to drop part of a request", () => {
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("extraRequest");
    expect(system).toContain("Never silently drop");
  });

  it("asks for the granularity alongside the date", () => {
    // The window the date is matched in is decided by this field, so the
    // prompt has to name it and say what the three values mean.
    const { system } = buildCommandMessages(base, "persona");
    expect(system).toContain("meetingDateGranularity");
    expect(system).toContain('granularity "month"');
  });

  it("includes section titles only when it was given some", () => {
    expect(buildCommandMessages(base, "p").system).not.toContain("Sections on the meeting");
    const withSections = buildCommandMessages(
      { ...base, sectionTitles: ["Discussion", "Consent Agenda"] },
      "p"
    );
    expect(withSections.system).toContain("Discussion, Consent Agenda");
  });
});
