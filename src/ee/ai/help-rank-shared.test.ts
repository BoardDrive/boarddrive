import { describe, expect, it } from "vitest";
import type { HelpTopic } from "@/lib/help/types";
import {
  NO_TOPIC_LABEL,
  buildHelpRankRequest,
  HELP_RANK_KEYWORD_SAFETY,
  HELP_RANK_MIN_TOPICS,
  mergeHelpRanking,
  parseHelpRankResponse,
  selectHelpTopics,
} from "./help-rank-shared";

function topic(id: string, extra: Partial<HelpTopic> = {}): HelpTopic {
  return { id, title: `Title ${id}`, keywords: [], roles: ["SUPERUSER"], body: `Body of ${id}.`, ...extra };
}

describe("buildHelpRankRequest", () => {
  it("offers every candidate topic plus a none option as one choice question", () => {
    const req = buildHelpRankRequest({
      question: "how do I take the agenda back down?",
      currentPath: "/meetings/abc",
      topics: [topic("publish-agenda"), topic("unpublish")],
    });
    expect(req.state).toEqual({ question: "how do I take the agenda back down?", page: "/meetings/abc" });
    expect(req.questions.article.type).toBe("choice");
    expect(Object.keys(req.questions.article.criteria)).toEqual([
      "publish-agenda",
      "unpublish",
      NO_TOPIC_LABEL,
    ]);
  });

  it("describes a topic by title, phrasings, and a plain-text body excerpt", () => {
    const req = buildHelpRankRequest({
      question: "q",
      topics: [
        topic("t", {
          phrasings: ["I published it by mistake"],
          body: "Open :icon:tools: **Tools** and pick Unpublish. " + "x".repeat(1000),
        }),
      ],
    });
    const d = req.questions.article.criteria.t;
    expect(d).toContain("Title t");
    expect(d).toContain("Asked as: I published it by mistake");
    expect(d).toContain("Open Tools and pick Unpublish.");
    expect(d).not.toContain(":icon:");
    expect(d).not.toContain("**");
    expect(d.length).toBeLessThan(600);
  });

  it("omits the page when there is none", () => {
    expect(buildHelpRankRequest({ question: "q", topics: [topic("a")] }).state).toEqual({ question: "q" });
  });
});

describe("parseHelpRankResponse", () => {
  const valid = new Set(["a", "b", "c"]);

  it("orders offered topics by probability and drops the none label", () => {
    const raw = {
      answers: {
        article: { type: "choice", choice: "b", confidence: 0.8, probabilities: { a: 0.1, b: 0.6, c: 0.05, [NO_TOPIC_LABEL]: 0.25 } },
      },
    };
    expect(parseHelpRankResponse(raw, valid)).toEqual({
      scored: [
        { id: "b", p: 0.6 },
        { id: "a", p: 0.1 },
        { id: "c", p: 0.05 },
      ],
      none: 0.25,
    });
  });

  it("drops labels the caller never offered", () => {
    const raw = { answers: { article: { probabilities: { secret: 0.9, a: 0.1 } } } };
    expect(parseHelpRankResponse(raw, valid)).toEqual({ scored: [{ id: "a", p: 0.1 }], none: 0 });
  });

  it("returns null for anything that is not a usable choice answer", () => {
    expect(parseHelpRankResponse(null, valid)).toBeNull();
    expect(parseHelpRankResponse({}, valid)).toBeNull();
    expect(parseHelpRankResponse({ answers: { article: { probabilities: [0.5] } } }, valid)).toBeNull();
    expect(parseHelpRankResponse({ answers: { article: { probabilities: { a: "high" } } } }, valid)).toBeNull();
    expect(parseHelpRankResponse({ answers: { article: { probabilities: { [NO_TOPIC_LABEL]: 1 } } } }, valid)).toBeNull();
  });
});

describe("mergeHelpRanking", () => {
  const visible = [topic("a"), topic("b"), topic("c"), topic("d")];

  it("is exactly the keyword order padded with the rest when there is no model order", () => {
    expect(mergeHelpRanking(null, [topic("c"), topic("a")], visible).map((t) => t.id)).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("puts the model order first, then keyword hits, then everything else, once each", () => {
    expect(mergeHelpRanking(["b", "d"], [topic("c"), topic("b")], visible).map((t) => t.id)).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
  });

  it("never returns a topic outside the visible set", () => {
    expect(mergeHelpRanking(["zzz", "a"], [topic("yyy")], visible).map((t) => t.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});

describe("selectHelpTopics", () => {
  // 20 visible topics, t0..t19.
  const visible = Array.from({ length: 20 }, (_, i) => topic(`t${i}`));
  const ids = (r: { topics: HelpTopic[] }) => r.topics.map((t) => t.id);

  /** A ranking over every visible topic: the listed ids get the listed
   *  probabilities, everything else shares what is left. */
  function ranking(head: [string, number][], none = 0) {
    const headIds = new Set(head.map(([id]) => id));
    const rest = visible.filter((t) => !headIds.has(t.id));
    const left = Math.max(0, 1 - none - head.reduce((s, [, p]) => s + p, 0));
    return {
      scored: [
        ...head.map(([id, p]) => ({ id, p })),
        ...rest.map((t) => ({ id: t.id, p: left / rest.length })),
      ],
      none,
    };
  }

  it("is exactly today's keyword behaviour when there is no ranking", () => {
    const r = selectHelpTopics(null, [topic("t5"), topic("t2")], visible, 8);
    expect(ids(r)).toEqual(["t5", "t2", "t0", "t1", "t3", "t4", "t6", "t7"]);
    expect(r.trimmed).toBe(false);
  });

  it("cuts a confident ranking to a short list, keyword hits included", () => {
    const r = selectHelpTopics(
      ranking([["t7", 0.8], ["t3", 0.15]]),
      [topic("t12"), topic("t13"), topic("t14"), topic("t15")],
      visible,
      40
    );
    // Min topics from the model's order, then the top keyword hits.
    expect(r.topics.length).toBe(HELP_RANK_MIN_TOPICS + HELP_RANK_KEYWORD_SAFETY);
    expect(ids(r).slice(0, 2)).toEqual(["t7", "t3"]);
    expect(ids(r)).toEqual(expect.arrayContaining(["t12", "t13", "t14"]));
    expect(ids(r)).not.toContain("t15");
    expect(r.trimmed).toBe(true);
  });

  it("keeps going until the probability is covered when the model is unsure", () => {
    // Flat ranking: 95% of the mass needs 19 of the 20 topics.
    const r = selectHelpTopics(ranking([]), [], visible, 40);
    expect(r.topics.length).toBe(19);
  });

  it("does not trim when the model's likeliest answer is none of these", () => {
    const r = selectHelpTopics(ranking([["t1", 0.3]], 0.6), [], visible, 40);
    expect(r.topics.length).toBe(20);
    expect(r.trimmed).toBe(false);
  });

  it("never exceeds the cap", () => {
    const r = selectHelpTopics(ranking([]), [], visible, 5);
    expect(r.topics.length).toBe(5);
  });
});
