import { describe, expect, it } from "vitest";
import {
  CLEARED_MOTION,
  hasRecordedMotion,
  itemOffersAddMotion,
  sectionOffersAddMotion,
  snapshotMotion,
  type MotionResult,
  type Vote,
} from "./minutes-motion";

const BLANK = { motionText: "", motionByUserId: null, secondedByUserId: null, votes: {}, motionResult: null };
const MEMBER = "11111111-1111-4111-8111-111111111111";

describe("hasRecordedMotion", () => {
  it("is false for a blank row", () => {
    expect(hasRecordedMotion(BLANK)).toBe(false);
    expect(hasRecordedMotion({ ...BLANK, motionText: "   " })).toBe(false);
  });

  it("counts any one of text, mover, seconder, a vote or a result", () => {
    expect(hasRecordedMotion({ ...BLANK, motionText: "Approve as presented" })).toBe(true);
    expect(hasRecordedMotion({ ...BLANK, motionByUserId: MEMBER })).toBe(true);
    expect(hasRecordedMotion({ ...BLANK, secondedByUserId: MEMBER })).toBe(true);
    expect(hasRecordedMotion({ ...BLANK, votes: { [MEMBER]: "yes" } })).toBe(true);
    expect(hasRecordedMotion({ ...BLANK, motionResult: "CARRIED" })).toBe(true);
  });

  it("is false again once CLEARED_MOTION is applied", () => {
    const row = { ...BLANK, motionText: "x", motionByUserId: MEMBER, votes: { [MEMBER]: "no" }, motionResult: "FAILED" };
    expect(hasRecordedMotion({ ...row, ...CLEARED_MOTION })).toBe(false);
  });
});

describe("itemOffersAddMotion", () => {
  it("offers it on a motion item with no recommended action and nothing recorded", () => {
    expect(itemOffersAddMotion("MOTION", false, false)).toBe(true);
    expect(itemOffersAddMotion(null, false, false)).toBe(true);
  });

  it("never on a Statement or a roll call", () => {
    expect(itemOffersAddMotion("STATEMENT", false, false)).toBe(false);
    expect(itemOffersAddMotion("ROLL_CALL", false, false)).toBe(false);
  });

  it("not when the agenda already proposes a motion, or one was recorded", () => {
    expect(itemOffersAddMotion("MOTION", true, false)).toBe(false);
    expect(itemOffersAddMotion("MOTION", false, true)).toBe(false);
  });
});

describe("sectionOffersAddMotion", () => {
  it("offers it only with no agenda motion and nothing recorded", () => {
    expect(sectionOffersAddMotion(false, false)).toBe(true);
    expect(sectionOffersAddMotion(true, false)).toBe(false);
    expect(sectionOffersAddMotion(false, true)).toBe(false);
  });
});

describe("snapshotMotion", () => {
  const RECORDED = {
    motionText: "Approve the consent agenda",
    motionByUserId: MEMBER,
    secondedByUserId: "22222222-2222-4222-8222-222222222222",
    votes: { [MEMBER]: "yes" as Vote },
    motionResult: "CARRIED" as MotionResult,
  };

  it("covers exactly the fields CLEARED_MOTION wipes, so an undo cannot miss one", () => {
    expect(Object.keys(snapshotMotion({})).sort()).toEqual(Object.keys(CLEARED_MOTION).sort());
  });

  it("round-trips: clear then restore leaves the row as it was", () => {
    const row = { notes: "kept", ...RECORDED };
    const snapshot = snapshotMotion(row);
    const cleared = { ...row, ...CLEARED_MOTION };
    expect(hasRecordedMotion(cleared)).toBe(false);
    const restored = { ...cleared, ...snapshot };
    expect(restored).toEqual(row);
    expect(hasRecordedMotion(restored)).toBe(true);
  });

  it("fills blanks for a row with nothing recorded", () => {
    expect(snapshotMotion({})).toEqual(BLANK);
    expect(snapshotMotion({ motionText: null, votes: null, motionResult: null })).toEqual(BLANK);
  });

  it("copies the votes so a later edit to the row cannot change the snapshot", () => {
    const votes: Record<string, Vote> = { [MEMBER]: "yes" };
    const snapshot = snapshotMotion({ ...RECORDED, votes });
    votes[MEMBER] = "no";
    expect(snapshot.votes[MEMBER]).toBe("yes");
  });
});
