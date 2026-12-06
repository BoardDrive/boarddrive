import { describe, it, expect } from "vitest";
import type { MinutesMotion } from "@/ee/ai/minutes-shared";
import { isSameVote, motionTimestampMs, uniqueMotions } from "./motion-dedupe";

const vote = (votesFor: number, votesAgainst = 0, result: "CARRIED" | "FAILED" = "CARRIED") => ({
  result,
  votesFor,
  votesAgainst,
  abstentions: 0,
  details: "",
});

// The LHS consent agenda, 2026-09-22: one vote, reported twice.
const VERBATIM: MinutesMotion = {
  text:
    "I move to approve the consent agenda items as presented, including the three-year contract extension with Visual Image Photography, acceptance of gifts to the district, approval to begin the annual audit and engagement letters for FY26, minutes of the March 3, 2026 Committee of the Whole meeting, regular and executive session minutes of the March 18, 2026 meeting, disposal of surplus personal property, approval to expend funds for 2026-2027, the 2026-2027 Board meeting calendar, junior early graduates for 2025-2026, personnel recommendations Exhibits A and B including appointment of Katie Mohr to Assistant Principal, bills paid in the amount of $7,045,427.92, and account transfer of vending machine proceeds in the amount of $32,557.46.",
  movedBy: "Beth Pope",
  secondedBy: "Board Member",
  voteResult: {
    ...vote(5),
    individualVotes: [
      { memberName: "John Anderson", vote: "yes" },
      { memberName: "Stephen Carlson", vote: "yes" },
      { memberName: "Tasia Fields", vote: "yes" },
      { memberName: "Natalia Martinez", vote: "yes" },
      { memberName: "Tony DeMonte", vote: "yes" },
    ],
  },
};
const PARAPHRASE: MinutesMotion = {
  text:
    "Motion to approve the consent agenda as presented, including the VIP photography contract extension, acceptance of gifts, approval to begin the annual audit, minutes from March 3 and March 18, 2026 meetings, disposal of surplus property, expenditure authorization for 2026-2027, meeting calendar, junior early graduates, personnel recommendations including Katie Mohr's appointment, bills paid, and vending machine proceeds transfer.",
  voteResult: vote(5),
};

describe("motionTimestampMs", () => {
  it("reads HH:MM:SS and MM:SS", () => {
    expect(motionTimestampMs("01:02:03")).toBe(3_723_000);
    expect(motionTimestampMs("02:03")).toBe(123_000);
  });
  it("rejects junk", () => {
    expect(motionTimestampMs(undefined)).toBeNull();
    expect(motionTimestampMs("soon")).toBeNull();
  });
});

describe("uniqueMotions", () => {
  it("collapses the consent agenda reported verbatim and paraphrased", () => {
    const out = uniqueMotions([VERBATIM, PARAPHRASE]);
    expect(out).toHaveLength(1);
    expect(out[0].movedBy).toBe("Beth Pope");
    expect(out[0].voteResult?.individualVotes).toHaveLength(5);
  });

  it("keeps the fuller copy even when it is reported second", () => {
    const out = uniqueMotions([PARAPHRASE, VERBATIM]);
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe(VERBATIM.text);
  });

  it("collapses by time when both copies carry one", () => {
    expect(
      isSameVote(
        { text: "Motion to adjourn", timestamp: "02:10:05", voteResult: vote(5) },
        { text: "The board voted to end the meeting", timestamp: "02:10:30", voteResult: vote(5) },
      ),
    ).toBe(true);
  });

  // A consent item pulled and voted on separately is a real second motion.
  it("keeps a separate vote minutes later with the same tally", () => {
    const out = uniqueMotions([
      { ...PARAPHRASE, timestamp: "01:12:00" },
      { text: "Motion to approve item 8-G, pulled from consent", timestamp: "01:18:30", voteResult: vote(5) },
    ]);
    expect(out).toHaveLength(2);
  });

  it("keeps two unrelated motions with no timestamps", () => {
    const out = uniqueMotions([
      { text: "Motion to approve the bus contract with First Student", voteResult: vote(5) },
      { text: "Motion to adopt the 2026-2027 budget", voteResult: vote(5) },
    ]);
    expect(out).toHaveLength(2);
  });

  // The live miss: both copies stamped, the reading of the list between them.
  it("collapses the consent pair stamped a couple of minutes apart", () => {
    const out = uniqueMotions(
      [
        { ...VERBATIM, timestamp: "01:10:05" },
        { ...PARAPHRASE, timestamp: "01:12:20" },
      ],
      { consent: true },
    );
    expect(out).toHaveLength(1);
    expect(out[0].movedBy).toBe("Beth Pope");
  });

  it("does not stretch the time allowance outside a consent agenda", () => {
    const out = uniqueMotions([
      { ...VERBATIM, timestamp: "01:10:05" },
      { ...PARAPHRASE, timestamp: "01:12:20" },
    ]);
    expect(out).toHaveLength(2);
  });

  it("merges a copy with no vote result into the one that has it", () => {
    const out = uniqueMotions(
      [
        { ...PARAPHRASE, voteResult: undefined, timestamp: "01:12:20" },
        { ...VERBATIM, timestamp: "01:10:05" },
      ],
      { consent: true },
    );
    expect(out).toHaveLength(1);
    expect(out[0].voteResult?.individualVotes).toHaveLength(5);
  });

  it("keeps a pulled item beside the consent motion even in the consent block", () => {
    const out = uniqueMotions(
      [
        { ...PARAPHRASE, timestamp: "01:12:20" },
        { text: "Motion to approve item 8-G, pulled from consent", timestamp: "01:14:00", voteResult: vote(5) },
      ],
      { consent: true },
    );
    expect(out).toHaveLength(2);
  });

  it("never merges different outcomes", () => {
    expect(
      isSameVote(
        { text: "Motion to approve the handbook", timestamp: "01:00:00", voteResult: vote(5) },
        { text: "Motion to approve the handbook", timestamp: "01:00:10", voteResult: vote(4, 1) },
      ),
    ).toBe(false);
  });

  it("fills a missing timestamp from the dropped copy", () => {
    const out = uniqueMotions([VERBATIM, { ...PARAPHRASE, timestamp: "01:12:00" }]);
    expect(out[0].timestamp).toBe("01:12:00");
  });
});
