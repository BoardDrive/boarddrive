import { describe, expect, it } from "vitest";
import { HELP_TOPICS } from "@/lib/help/registry";
import { parseHelpQuery, rankHelpTopics, stemWord } from "@/lib/help/search";
import type { HelpTopic } from "@/lib/help/types";

const ids = (topics: HelpTopic[]) => topics.map((t) => t.id);
const rank = (query: string) => ids(rankHelpTopics(HELP_TOPICS, query));

describe("stemWord", () => {
  it("folds inflections of the same word onto one key", () => {
    for (const group of [
      ["publish", "publishes", "published", "publishing"],
      ["attachment", "attachments"],
      ["vote", "votes", "voted", "voting"],
      ["meeting", "meetings"],
      ["minute", "minutes"],
      ["setting", "settings"],
      ["see", "seeing"],
      ["copy", "copies"],
    ]) {
      const stems = new Set(group.map(stemWord));
      expect(stems, group.join("/")).toHaveLength(1);
    }
  });

  it("leaves words that only look plural alone", () => {
    expect(stemWord("status")).toBe("status");
    expect(stemWord("access")).toBe("access");
  });
});

describe("parseHelpQuery", () => {
  it("drops stopwords and holds question words aside", () => {
    const q = parseHelpQuery("How do I publish a meeting?");
    expect(q.strong).toEqual([stemWord("publish"), stemWord("meeting")]);
    expect(q.weak).toEqual(["how"]);
  });

  it("keeps a question that is nothing but question words from matching on score alone", () => {
    expect(rank("how do I")).toEqual([]);
    expect(rank("the a")).toEqual([]);
  });

  it("still honours a curated keyword made entirely of question words", () => {
    expect(rank("why can't i")).toContain("why-cant-i-publish");
  });
});

describe("rankHelpTopics", () => {
  it("returns the input order for an empty query", () => {
    expect(rankHelpTopics(HELP_TOPICS, "  ")).toEqual(HELP_TOPICS);
  });

  it("still ranks plain keyword searches precisely", () => {
    expect(rank("board packet")[0]).toBe("board-packet");
    expect(rank("consent agenda")[0]).toBe("consent-agenda");
    expect(rank("minutes mode")[0]).toBe("minutes-mode");
    // "roll call" genuinely belongs to two topics — one records it, one
    // explains the recommended-action kind — so assert both, not an order.
    expect(rank("roll call").slice(0, 2).sort()).toEqual([
      "recommended-action",
      "roll-call-and-votes",
    ]);
  });

  it("does not let a short keyword query drag in every loosely related guide", () => {
    // Every term still has to hit: "publish packet" is about packets, not
    // about the six other topics that mention publishing.
    const results = rank("publish packet");
    expect(results).not.toContain("publish-meeting");
    expect(results.length).toBeLessThan(6);
  });

  it("answers whole questions, not just keywords", () => {
    const cases: [string, string][] = [
      ["how do I stop board members from seeing a draft agenda?", "who-can-see-what"],
      ["I published the wrong agenda by mistake", "unpublish-meeting"],
      ["the agenda is published but nothing shows on our website", "public-visibility-delay"],
      ["a board member cannot log in", "magic-link"],
      ["scan a sign in code from a tablet", "magic-link"],
      ["we got a records request, which packet is safe to send?", "which-download"],
      ["my upload keeps failing", "attachment-size-limits"],
      ["the board approved the minutes last night, what now?", "upload-approved-minutes"],
      ["stop rebuilding the same agenda every month", "templates-overview"],
      ["a board member's term ended", "remove-user"],
      ["can I hide something from the board as well?", "private-sections-visibility"],
      ["what do the avatar circles on the dashboard mean", "dashboard-active-users"],
    ];
    for (const [question, expected] of cases) {
      expect(rank(question).slice(0, 3), question).toContain(expected);
    }
  });

  it("tolerates inflected wording the corpus does not use", () => {
    expect(rank("publishing a meeting").slice(0, 3)).toContain("publish-meeting");
    expect(rank("reordering attachments").slice(0, 3)).toContain("reorder-attachments");
  });

  it("ignores a topic that only shares body words with the question", () => {
    // "coloured" appears in a body but is nobody's title, keyword or phrasing.
    for (const id of rank("coloured")) {
      const topic = HELP_TOPICS.find((t) => t.id === id)!;
      const strong = [topic.title, ...topic.keywords, ...(topic.phrasings ?? [])]
        .join(" ")
        .toLowerCase();
      expect(strong, id).toContain("colour");
    }
  });
});

describe("help corpus", () => {
  it("gives every topic several ways of being asked for", () => {
    for (const topic of HELP_TOPICS) {
      expect(topic.phrasings?.length ?? 0, topic.id).toBeGreaterThanOrEqual(3);
    }
  });

  it("never lets two topics claim the same question", () => {
    const owner = new Map<string, string>();
    for (const topic of HELP_TOPICS) {
      for (const phrasing of topic.phrasings ?? []) {
        const key = phrasing.trim().toLowerCase();
        expect(owner.get(key), `${key} (${owner.get(key)} vs ${topic.id})`).toBeUndefined();
        owner.set(key, topic.id);
      }
    }
  });

  it("retrieves the right topic for every phrasing it claims", () => {
    const misses: string[] = [];
    for (const topic of HELP_TOPICS) {
      for (const phrasing of topic.phrasings ?? []) {
        if (!rank(phrasing).slice(0, 3).includes(topic.id)) {
          misses.push(`${topic.id}: ${phrasing}`);
        }
      }
    }
    expect(misses).toEqual([]);
  });
});
