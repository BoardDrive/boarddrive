import { describe, expect, it } from "vitest";
import { carriedAbsences, propagateAbsence, votesWithCarriedAbsences } from "./minutes-absence";

const SECTIONS = [
  { id: "s1", items: [{ id: "roll" }, { id: "m1" }] },
  { id: "s2", items: [{ id: "m2" }, { id: "m3" }] },
];

describe("carriedAbsences", () => {
  it("carries roll-call absences into every later motion nobody has voted on", () => {
    const out = carriedAbsences(SECTIONS, {}, { roll: { a: "present", b: "absent", c: "absent" } });
    expect(out["item:roll"]).toEqual([]);
    expect(out["item:m1"]).toEqual(["b", "c"]);
    expect(out["section:s2"]).toEqual(["b", "c"]);
    expect(out["item:m3"]).toEqual(["b", "c"]);
  });

  it("lets a late arrival drop off from the motion they arrive at onward", () => {
    const out = carriedAbsences(SECTIONS, {}, {
      roll: { a: "present", b: "absent", c: "absent" },
      m1: { a: "yes", b: "yes", c: "absent" },
    });
    expect(out["item:m1"]).toEqual(["b", "c"]);
    expect(out["item:m2"]).toEqual(["c"]);
  });

  it("walks a section's own motion before its items", () => {
    const out = carriedAbsences(SECTIONS, { s2: { a: "absent" } }, { roll: { b: "absent" } });
    expect(out["section:s2"]).toEqual(["b"]);
    expect(out["item:m2"]).toEqual(["a"]);
  });

  it("skips blocks with nothing recorded instead of resetting the carry", () => {
    const out = carriedAbsences(SECTIONS, {}, { roll: { b: "absent" }, m1: {} });
    expect(out["item:m2"]).toEqual(["b"]);
  });
});

describe("votesWithCarriedAbsences", () => {
  it("fills an untouched motion with the carried absences", () => {
    expect(votesWithCarriedAbsences({}, ["b"])).toEqual({ b: "absent" });
  });

  it("never layers over a motion that already has votes", () => {
    const stored = { a: "yes" };
    expect(votesWithCarriedAbsences(stored, ["b"])).toBe(stored);
  });
});

describe("propagateAbsence", () => {
  const recorded = {
    roll: { a: "present", b: "present" },
    m1: { a: "yes" },
    m2: { a: "no", b: "yes" },
    m3: { a: "yes" },
  };

  it("fills a next-day roll-call absence into every recorded motion with no mark for them", () => {
    const itemVotes = { roll: { a: "present", c: "absent" }, m1: { a: "yes" }, m3: { a: "yes" } };
    expect(propagateAbsence(SECTIONS, {}, itemVotes, "item:roll", "c", true)).toEqual([
      { key: "item:m1", votes: { a: "yes", c: "absent" } },
      { key: "item:m3", votes: { a: "yes", c: "absent" } },
    ]);
  });

  it("stops at the first motion the member voted on", () => {
    const changes = propagateAbsence(SECTIONS, {}, { ...recorded, roll: { b: "absent" } }, "item:roll", "b", true);
    expect(changes.map((c) => c.key)).toEqual(["item:m1"]);
  });

  it("skips motions nobody has voted on rather than creating them", () => {
    const changes = propagateAbsence(SECTIONS, { s2: {} }, recorded, "item:roll", "c", true);
    expect(changes.map((c) => c.key)).toEqual(["item:m1", "item:m2", "item:m3"]);
  });

  it("unticking removes the run of Absent marks after it, and nothing past a vote", () => {
    const itemVotes = {
      roll: { a: "present" },
      m1: { a: "yes", c: "absent" },
      m2: { a: "yes", c: "yes" },
      m3: { a: "yes", c: "absent" },
    };
    expect(propagateAbsence(SECTIONS, {}, itemVotes, "item:roll", "c", false)).toEqual([
      { key: "item:m1", votes: { a: "yes" } },
    ]);
  });
});
