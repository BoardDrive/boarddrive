import { describe, it, expect } from "vitest";
import { orderVotesByRotation, votingOrder } from "./motion-star";

const MEMBERS = [
  { id: "a", name: "Dana Adams" },
  { id: "b", name: "Lee Brown" },
  { id: "c", name: "Sam Chen" },
  { id: "p", name: "Pat President" },
];

describe("orderVotesByRotation", () => {
  it("matches the motion tracker's row order: star first, wrap, votes-last at the bottom", () => {
    const rows = votingOrder(MEMBERS, "p", "b").map((m) => m.name);
    expect(rows).toEqual(["Lee Brown", "Sam Chen", "Dana Adams", "Pat President"]);

    const votes = [
      { memberName: "Dana Adams", vote: "yes" },
      { memberName: "Pat President", vote: "yes" },
      { memberName: "Sam Chen", vote: "no" },
      { memberName: "Lee Brown", vote: "yes" },
    ];
    expect(orderVotesByRotation(votes, MEMBERS, "p", "b").map((v) => v.memberName)).toEqual(rows);
  });

  it("matches a vote recorded by last name only, when the last name is unique", () => {
    const votes = [{ memberName: "Chen" }, { memberName: "brown" }];
    expect(orderVotesByRotation(votes, MEMBERS, "p", "b").map((v) => v.memberName)).toEqual([
      "brown",
      "Chen",
    ]);
  });

  it("keeps a vote that matches no one, at the end", () => {
    const votes = [{ memberName: "Someone Else" }, { memberName: "Sam Chen" }];
    expect(orderVotesByRotation(votes, MEMBERS, "p", "a").map((v) => v.memberName)).toEqual([
      "Sam Chen",
      "Someone Else",
    ]);
  });

  it("falls back to alphabetical with votes-last at the bottom when a motion has no star", () => {
    const votes = [{ memberName: "Pat President" }, { memberName: "Sam Chen" }, { memberName: "Dana Adams" }];
    expect(orderVotesByRotation(votes, MEMBERS, "p", null).map((v) => v.memberName)).toEqual([
      "Dana Adams",
      "Sam Chen",
      "Pat President",
    ]);
  });
});
