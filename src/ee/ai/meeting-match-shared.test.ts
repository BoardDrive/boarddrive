import { describe, expect, it } from "vitest";
import {
  buildMeetingMatchRequest,
  parseMeetingMatchResponse,
  pickByMatchScores,
} from "./meeting-match-shared";

const cands = [
  { id: "a", title: "Regular Meeting", date: "2026-08-18", sectionTitles: ["Opening", "Action Items"] },
  { id: "b", title: "Curriculum Committee Meeting", date: "2026-09-10", sectionTitles: ["Call to Order"] },
  { id: "c", title: "Regular Meeting", date: "2026-07-28", sectionTitles: ["Opening"] },
  { id: "d", title: "Regular Meeting", date: "2026-06-16", sectionTitles: ["Opening"] },
  { id: "e", title: "Regular Meeting", date: "2026-05-26", sectionTitles: ["Opening"] },
];

describe("meeting match", () => {
  it("asks one noul question per candidate and carries titles only", () => {
    const req = buildMeetingMatchRequest({ title: "Regular Meeting", sectionTitles: ["Opening"] }, cands);
    expect(Object.keys(req.questions)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    expect(req.questions.m1!.type).toBe("noul");
    expect(req.questions.m1!.instructions).toContain("Curriculum Committee Meeting");
  });

  it("reads noul probabilities and ignores keys it did not ask about", () => {
    const scores = parseMeetingMatchResponse(
      { answers: { m0: { noul: 0.9 }, m1: { noul: 0.05 }, zzz: { noul: 1 } } },
      cands
    );
    expect(scores?.get("a")).toBe(0.9);
    expect(scores?.get("b")).toBe(0.05);
    expect(scores?.has("zzz")).toBe(false);
  });

  it("returns null for an unusable response so the caller falls back", () => {
    expect(parseMeetingMatchResponse({}, cands)).toBeNull();
    expect(parseMeetingMatchResponse({ answers: { m0: { noul: "x" } } }, cands)).toBeNull();
  });

  it("picks the newest candidates the model said yes to", () => {
    const scores = new Map([["a", 0.9], ["b", 0.1], ["c", 0.8], ["d", 0.7], ["e", 0.95]]);
    expect(pickByMatchScores(cands, scores, 3).map((m) => m.id)).toEqual(["a", "c", "d"]);
  });

  it("believes a model that says none of them match", () => {
    const scores = new Map(cands.map((c) => [c.id, 0.02] as const));
    expect(pickByMatchScores(cands, scores, 3)).toEqual([]);
  });
});
