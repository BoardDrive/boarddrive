import { describe, it, expect } from "vitest";
import {
  motionSentenceRuns,
  hasAnyMotionData,
  isMotionStyle,
  MOTION_STYLES,
  withoutMotionData,
  type MotionSentenceData,
  type MotionStyle,
} from "./minutes-sentence";

/**
 * This module is the contract between two surfaces: the .docx export builds
 * its motion paragraph from these runs, and the paper minutes editor renders
 * the same runs as the sentence it shows whenever a motion is closed. The
 * editor's whole claim is that what is on screen is what exports, so a change
 * to the wording here is a change to both — which is what these assert.
 */

const NAMES = {
  u1: "Ruth Delgado",
  u2: "Marcus Chen",
  u3: "Tom Whitfield",
  u4: "Ellen Alvarez",
};

const base: MotionSentenceData = {
  motionText: "",
  recommendedAction: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
  votedAt: null,
};

/** The record as text, one line per `newLine`. */
const text = (data: MotionSentenceData, date = "2026-09-08", tz = "America/Chicago") =>
  motionSentenceRuns(data, NAMES, date, tz)
    .map((r) => (r.newLine ? "\n" : "") + r.text)
    .join("");

describe("motionSentenceRuns", () => {
  it("writes the motion as lines: mover, seconder and motion, each vote, then the result", () => {
    expect(
      text({
        ...base,
        motionText: "to approve the consent agenda.",
        motionByUserId: "u2",
        secondedByUserId: "u1",
        votes: { u1: "yes", u2: "yes", u4: "absent", u3: "no" },
        motionResult: "CARRIED",
      })
    ).toBe(
      "Marcus Chen made the following motion, which was seconded by Ruth Delgado: \u201Cto approve the consent agenda.\u201D\n" +
        "AYES: Marcus Chen, Ruth Delgado.\n" +
        "NAYS: Tom Whitfield.\n" +
        "ABSENT: Ellen Alvarez.\n" +
        "Motion carried."
    );
  });

  it("bolds the vote labels and the verdict, and nothing else", () => {
    const runs = motionSentenceRuns(
      { ...base, motionText: "to adjourn", motionByUserId: "u1", votes: { u2: "yes" }, motionResult: "CARRIED" },
      NAMES,
      "2026-09-08",
      "America/Chicago"
    );
    expect(runs.filter((r) => r.bold).map((r) => r.text)).toEqual(["AYES: ", "Motion carried."]);
  });

  it("falls back to the agenda's proposed motion when nothing was typed", () => {
    expect(
      text({ ...base, recommendedAction: "to approve the bills", motionResult: "CARRIED" })
    ).toBe("The following motion was made: \u201Cto approve the bills.\u201D\nMotion carried.");
  });

  it("lists abstentions on their own line, after the nays", () => {
    expect(
      text({
        ...base,
        motionText: "to approve the trip",
        votes: { u1: "yes", u4: "abstain", u3: "no" },
      })
    ).toBe(
      "The following motion was made: \u201Cto approve the trip.\u201D\n" +
        "AYES: Ruth Delgado.\n" +
        "NAYS: Tom Whitfield.\n" +
        "ABSTAINED: Ellen Alvarez."
    );
  });

  it("never names a member marked back present", () => {
    const out = text({ ...base, motionText: "to adjourn", votes: { u1: "yes", u2: "present" } as MotionSentenceData["votes"] });
    expect(out).not.toContain("Marcus Chen");
  });

  it("names no seconder when nobody seconded", () => {
    expect(text({ ...base, motionText: "to approve the trip", motionByUserId: "u1" })).toBe(
      "Ruth Delgado made the following motion: \u201Cto approve the trip.\u201D"
    );
  });

  it("says who moved and seconded even without the motion's words", () => {
    expect(text({ ...base, motionByUserId: "u1", secondedByUserId: "u2" })).toBe(
      "Ruth Delgado made a motion, which was seconded by Marcus Chen."
    );
  });

  it("puts one line per motion, never a trailing break", () => {
    const runs = motionSentenceRuns(
      { ...base, motionText: "to adjourn", votes: { u1: "yes" }, motionResult: "FAILED" },
      NAMES,
      "2026-09-08",
      "America/Chicago"
    );
    expect(runs[0].newLine).toBeFalsy();
    expect(runs.filter((r) => r.newLine)).toHaveLength(2);
  });

  it("writes roll call as presence, not votes", () => {
    expect(
      text({
        ...base,
        recommendedActionType: "ROLL_CALL",
        votes: { u1: "present", u2: "present", u3: "absent" } as never,
      })
    ).toBe("Present: Marcus Chen, Ruth Delgado. Absent: Tom Whitfield. ");
  });

  it("prints a time taken on the meeting's own day", () => {
    expect(
      text({
        ...base,
        motionText: "to adjourn",
        motionResult: "CARRIED",
        votedAt: new Date("2026-09-09T01:12:00Z").toISOString(), // 8:12 PM Chicago
      })
    ).toBe("The following motion was made: \u201Cto adjourn.\u201D\nMotion carried. Recorded at 8:12 PM.");
  });

  it("suppresses a time recorded on another day", () => {
    // A motion first ticked during next-morning review says when it was typed,
    // not when the gavel fell — the minutes are the last place to blur that.
    expect(
      text({
        ...base,
        motionText: "to adjourn",
        motionResult: "CARRIED",
        votedAt: new Date("2026-09-12T15:00:00Z").toISOString(),
      })
    ).toBe("The following motion was made: \u201Cto adjourn.\u201D\nMotion carried.");
  });

  it("is empty when nothing has been recorded", () => {
    expect(motionSentenceRuns(base, NAMES, "2026-09-08", "America/Chicago")).toEqual([]);
    expect(
      motionSentenceRuns(
        { ...base, recommendedActionType: "STATEMENT", motionText: "noted" },
        NAMES,
        "2026-09-08",
        "America/Chicago"
      )
    ).toEqual([]);
  });
});

describe("hasAnyMotionData", () => {
  it("is false for a statement item however much is on it", () => {
    expect(
      hasAnyMotionData({ ...base, recommendedActionType: "STATEMENT", motionResult: "CARRIED" })
    ).toBe(false);
  });

  it("needs a recorded presence for a roll call, not just the action type", () => {
    expect(hasAnyMotionData({ ...base, recommendedActionType: "ROLL_CALL" })).toBe(false);
    expect(
      hasAnyMotionData({
        ...base,
        recommendedActionType: "ROLL_CALL",
        votes: { u1: "present" } as never,
      })
    ).toBe(true);
  });

  it("is true once any one motion field is set", () => {
    expect(hasAnyMotionData({ ...base, motionText: "to adjourn" })).toBe(true);
    expect(hasAnyMotionData({ ...base, motionByUserId: "u1" })).toBe(true);
    expect(hasAnyMotionData({ ...base, motionResult: "FAILED" })).toBe(true);
    expect(hasAnyMotionData({ ...base, votes: { u1: "yes" } })).toBe(true);
  });
});

describe("vote order", () => {
  const votes = { u1: "yes", u2: "yes", u3: "no", u4: "yes" } as const;

  it("prints alphabetically when no calling order is given", () => {
    expect(text({ ...base, votes })).toContain("AYES: Ellen Alvarez, Marcus Chen, Ruth Delgado.");
  });

  it("prints in the order the votes were called", () => {
    expect(text({ ...base, votes, voteOrder: ["u2", "u3", "u1", "u4"] })).toContain(
      "AYES: Marcus Chen, Ruth Delgado, Ellen Alvarez.\nNAYS: Tom Whitfield."
    );
  });

  // A former member who is no longer on the roster still voted.
  it("puts anyone missing from the order after it, alphabetically", () => {
    expect(text({ ...base, votes, voteOrder: ["u1"] })).toContain(
      "AYES: Ruth Delgado, Ellen Alvarez, Marcus Chen."
    );
  });

  it("orders a roll call the same way", () => {
    const rollCall = {
      ...base,
      recommendedActionType: "ROLL_CALL",
      votes: { u1: "present", u2: "present", u3: "absent", u4: "present" } as MotionSentenceData["votes"],
      voteOrder: ["u4", "u1", "u2", "u3"],
    };
    expect(text(rollCall)).toContain("Present: Ellen Alvarez, Ruth Delgado, Marcus Chen. Absent: Tom Whitfield.");
  });
});

describe("motion styles", () => {
  const full: MotionSentenceData = {
    ...base,
    motionText: "to approve the bills.",
    motionByUserId: "u1",
    secondedByUserId: "u2",
    votes: { u1: "yes", u2: "yes", u3: "no", u4: "absent" },
    motionResult: "CARRIED",
    voteOrder: ["u2", "u1", "u3", "u4"],
  };
  const styled = (data: MotionSentenceData, style: MotionStyle) =>
    motionSentenceRuns(data, NAMES, "2026-09-08", "America/Chicago", style)
      .map((r) => (r.newLine ? "\n" : "") + r.text)
      .join("");

  it("recognises exactly the four styles", () => {
    expect([...MOTION_STYLES].sort()).toEqual(["classic", "lines", "rollcall", "summary"]);
    expect(isMotionStyle("classic")).toBe(true);
    expect(isMotionStyle("narrative")).toBe(false);
    expect(isMotionStyle(undefined)).toBe(false);
  });

  it("defaults to lines", () => {
    expect(motionSentenceRuns(full, NAMES, "2026-09-08", "America/Chicago")).toEqual(
      motionSentenceRuns(full, NAMES, "2026-09-08", "America/Chicago", "lines")
    );
  });

  it("classic is the labeled form, with a break before the vote and before the verdict", () => {
    const runs = motionSentenceRuns(full, NAMES, "2026-09-08", "America/Chicago", "classic");
    expect(runs.filter((r) => r.newLine).map((r) => r.text)).toEqual(["Ayes: ", "Motion carried."]);
    expect(styled(full, "classic")).toBe(
      "Motion: to approve the bills. Moved by: Ruth Delgado. Seconded by: Marcus Chen.\n" +
        "Ayes: Marcus Chen, Ruth Delgado. Nays: Tom Whitfield. Absent: Ellen Alvarez.\nMotion carried."
    );
  });

  it("classic lists abstentions between the ayes and the nays and joins the time to the verdict", () => {
    expect(
      styled(
        { ...full, votes: { u1: "yes", u3: "no", u2: "abstain" }, votedAt: "2026-09-08T19:26:00-05:00" },
        "classic"
      )
    ).toBe(
      "Motion: to approve the bills. Moved by: Ruth Delgado. Seconded by: Marcus Chen.\n" +
        "Ayes: Ruth Delgado. Abstains: Marcus Chen. Nays: Tom Whitfield.\nMotion carried. Recorded at 7:26 PM."
    );
  });

  it("summary gives the count and names only the exceptions", () => {
    expect(styled(full, "summary")).toBe(
      "Motion by Ruth Delgado, seconded by Marcus Chen: \u201Cto approve the bills.\u201D\n" +
        "Motion carried 2\u20131. Nays: Tom Whitfield. Absent: Ellen Alvarez."
    );
  });

  it("summary prints a unanimous vote as one short count with no name lists", () => {
    expect(styled({ ...full, votes: { u1: "yes", u2: "yes" } }, "summary")).toBe(
      "Motion by Ruth Delgado, seconded by Marcus Chen: \u201Cto approve the bills.\u201D\n" +
        "Motion carried 2\u20130."
    );
  });

  it("summary handles a missing mover, missing words and a missing verdict", () => {
    expect(styled({ ...base, motionText: "to adjourn", votes: { u1: "yes" } }, "summary")).toBe(
      "Motion: \u201Cto adjourn.\u201D\nVote tally 1\u20130."
    );
    expect(styled({ ...base, secondedByUserId: "u2", motionResult: "FAILED" }, "summary")).toBe(
      "Motion seconded by Marcus Chen.\nMotion failed."
    );
  });

  it("rollcall puts each member's vote on its own line in calling order", () => {
    expect(styled(full, "rollcall")).toBe(
      "Motion by Ruth Delgado, seconded by Marcus Chen: \u201Cto approve the bills.\u201D\n" +
        "Roll call vote:\n" +
        "Marcus Chen \u2014 Aye\n" +
        "Ruth Delgado \u2014 Aye\n" +
        "Tom Whitfield \u2014 Nay\n" +
        "Ellen Alvarez \u2014 Absent\n" +
        "Motion carried 2\u20131."
    );
  });

  it("rollcall puts members outside the calling order last, alphabetically, and bolds only the vote words", () => {
    const runs = motionSentenceRuns(
      { ...full, voteOrder: ["u3"], votes: { u1: "yes", u2: "abstain", u3: "no" }, motionResult: null },
      NAMES,
      "2026-09-08",
      "America/Chicago",
      "rollcall"
    );
    const body = runs.map((r) => (r.newLine ? "\n" : "") + r.text).join("");
    expect(body).toContain("Tom Whitfield \u2014 Nay\nMarcus Chen \u2014 Abstain\nRuth Delgado \u2014 Aye");
    expect(runs.filter((r) => r.bold).map((r) => r.text)).toEqual([
      "Roll call vote:",
      "Nay",
      "Abstain",
      "Aye",
      "Vote tally",
    ]);
  });

  it("every style is empty when nothing was recorded, and leaves attendance roll call alone", () => {
    for (const style of MOTION_STYLES) {
      expect(motionSentenceRuns(base, NAMES, "2026-09-08", "America/Chicago", style)).toEqual([]);
      expect(
        styled({ ...base, recommendedActionType: "ROLL_CALL", votes: { u1: "present", u4: "absent" } }, style)
      ).toBe("Present: Ruth Delgado. Absent: Ellen Alvarez. ");
    }
  });

  it("every style prints the recorded time on the meeting's day and drops it otherwise", () => {
    for (const style of MOTION_STYLES) {
      expect(styled({ ...full, votedAt: "2026-09-08T19:26:00-05:00" }, style)).toContain("Recorded at 7:26 PM.");
      expect(styled({ ...full, votedAt: "2026-09-09T09:00:00-05:00" }, style)).not.toContain("Recorded");
    }
  });
});

describe("minutesMotionStyle setting", () => {
  it("accepts each style and refuses anything else", async () => {
    const { validateTenantSettingValue } = await import("@/lib/settings");
    for (const style of MOTION_STYLES) {
      expect(validateTenantSettingValue("minutesMotionStyle", style)).toBeNull();
    }
    expect(validateTenantSettingValue("minutesMotionStyle", "narrative")).toMatch(/minutesMotionStyle must be one of/);
  });
});

describe("withoutMotionData (committee meetings)", () => {
  it("leaves nothing to print for a fully recorded motion", () => {
    const recorded: MotionSentenceData = {
      ...base,
      motionText: "to approve the calendar",
      recommendedAction: "Approve the calendar",
      motionByUserId: "u1",
      secondedByUserId: "u2",
      votes: { u1: "yes", u2: "yes", u3: "no" },
      motionResult: "CARRIED",
      votedAt: "2026-09-08T19:26:00-05:00",
    };
    expect(hasAnyMotionData(recorded)).toBe(true);
    const stripped = withoutMotionData(recorded);
    expect(hasAnyMotionData(stripped)).toBe(false);
    expect(motionSentenceRuns(stripped, NAMES, "2026-09-08", "America/Chicago")).toEqual([]);
  });

  it("drops an untouched agenda motion and a recorded roll call", () => {
    expect(hasAnyMotionData(withoutMotionData({ ...base, recommendedAction: "Approve the bills" }))).toBe(false);
    const rollCall = { ...base, recommendedActionType: "ROLL_CALL", votes: { u1: "present" as const } };
    expect(hasAnyMotionData(rollCall)).toBe(true);
    expect(hasAnyMotionData(withoutMotionData(rollCall))).toBe(false);
  });

  it("keeps every other field", () => {
    const entry = { ...base, title: "Calendar", notesHtml: "<p>Moved by J. Doe.</p>" };
    const stripped = withoutMotionData(entry);
    expect(stripped.title).toBe("Calendar");
    expect(stripped.notesHtml).toBe("<p>Moved by J. Doe.</p>");
  });
});
