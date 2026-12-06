import { describe, it, expect } from "vitest";
import {
  defaultTierFor,
  isConsentAgendaSection,
  renderTier,
  groupBlocks,
  coerceNarratives,
  isRunOn,
  renderTierHtml,
  notesAreUnedited,
  segmentedItemsToMinutesOutput,
  minutesOutputFromJobResult,
  MAX_SENTENCE_WORDS,
  EMPTY_WINDOW_WORDS,
  CHRONOLOGY_WORDS,
  ITEM_SPAN_TAIL_SECONDS,
  itemSpanWords,
  itemVersions,
  fitToLimit,
  TIER_LIMITS,
  discussionLimitFor,
  eventSpanMinutes,
  FULL_MAX_WORDS,
  type Narratives,
} from "./tiers";
import type { MinutesMotion } from "@/ee/ai/minutes-shared";

function motion(over: Partial<MinutesMotion> = {}): MinutesMotion {
  return { text: "I move to approve.", movedBy: "Hartley", secondedBy: "Osei", timestamp: "00:05:00", ...over };
}

function narratives(over: Partial<Narratives> = {}): Narratives {
  return {
    discussion: {
      events: [
        { type: "presentation", voice: "staff", timestamp: "00:01:00", text: "Staff presented the bid." },
        { type: "question", voice: "member", timestamp: "00:03:00", text: "A member asked about the warranty." },
      ],
    },
    summary: { points: ["Staff presented the bid.", "The board asked about the warranty."] },
    topic: { text: "The board considered the roof replacement bid." },
    ...over,
  };
}

describe("defaultTierFor", () => {
  it("gives a consent-agenda item tier 0 even when the window is full of talk", () => {
    // One motion covers fifteen items and belongs to the section. The naive
    // behaviour is fifteen items each narrating the same motion.
    expect(defaultTierFor({ windowWords: 5_000, isConsentAgendaItem: true })).toBe(0);
  });

  it("gives an empty window tier 0", () => {
    expect(defaultTierFor({ windowWords: EMPTY_WINDOW_WORDS - 1 })).toBe(0);
  });

  it("gives STATEMENT and ROLL_CALL items tier 1", () => {
    expect(defaultTierFor({ windowWords: 300, recommendedActionType: "STATEMENT" })).toBe(1);
    expect(defaultTierFor({ windowWords: 300, recommendedActionType: "ROLL_CALL" })).toBe(1);
  });

  it("gives a routine uncontested motion tier 1", () => {
    expect(defaultTierFor({ windowWords: 100, recommendedActionType: "MOTION" })).toBe(1);
  });

  it("gives an ordinary item tier 2", () => {
    expect(defaultTierFor({ windowWords: 300, recommendedActionType: "MOTION" })).toBe(2);
  });

  it("escalates to tier 3 on any contested signal", () => {
    const base = { windowWords: 300, recommendedActionType: "MOTION" };
    expect(defaultTierFor({ ...base, hasFailedMotion: true })).toBe(3);
    expect(defaultTierFor({ ...base, hasAmendment: true })).toBe(3);
    expect(defaultTierFor({ ...base, hasSplitVote: true })).toBe(3);
    expect(defaultTierFor({ ...base, hasPublicComment: true })).toBe(3);
    expect(defaultTierFor({ ...base, windowWords: CHRONOLOGY_WORDS + 1 })).toBe(3);
  });

  it("lets a contested signal beat the routine-motion shortcut", () => {
    // Short window, but a failed motion — sequence is exactly what matters.
    expect(defaultTierFor({ windowWords: 50, recommendedActionType: "MOTION", hasFailedMotion: true })).toBe(3);
  });

  it("still gives an empty window tier 0 over a contested signal", () => {
    // Nothing was said; there is no chronology to write.
    expect(defaultTierFor({ windowWords: 0, hasFailedMotion: true })).toBe(0);
  });
});

describe("renderTier", () => {
  it("tier 0 renders motions and no prose", () => {
    const blocks = renderTier(0, narratives(), [motion()]);
    expect(blocks).toEqual([{ kind: "motion", motionIndex: 0 }]);
  });

  it("tier 0 holds even when narratives were generated", () => {
    expect(renderTier(0, narratives(), []).length).toBe(0);
  });

  it("tier 1 renders exactly the topic sentence", () => {
    const blocks = renderTier(1, narratives(), []);
    expect(blocks).toEqual([{ kind: "prose", text: "The board considered the roof replacement bid." }]);
  });

  it("tier 2 joins the points into one paragraph", () => {
    const blocks = renderTier(2, narratives(), []);
    expect(blocks).toEqual([
      { kind: "prose", text: "Staff presented the bid. The board asked about the warranty." },
    ]);
  });

  it("tier 3 interleaves a motion INSIDE the discussion by timestamp", () => {
    // The point of the tier: a failed amendment appears where it happened,
    // not appended after the deliberation it interrupted.
    const n = narratives({
      discussion: {
        events: [
          { type: "presentation", voice: "staff", timestamp: "00:01:00", text: "Staff presented." },
          { type: "discussion", voice: "member", timestamp: "00:09:00", text: "Discussion returned to the term." },
        ],
      },
    });
    const blocks = renderTier(3, n, [motion({ timestamp: "00:05:00" })]);
    expect(blocks).toEqual([
      { kind: "prose", text: "Staff presented." },
      { kind: "motion", motionIndex: 0 },
      { kind: "prose", text: "Discussion returned to the term." },
    ]);
  });

  it("tier 3 sorts a motion after an event sharing its timestamp", () => {
    const n = narratives({
      discussion: { events: [{ type: "discussion", voice: "member", timestamp: "00:05:00", text: "Debate closed." }] },
    });
    const blocks = renderTier(3, n, [motion({ timestamp: "00:05:00" })]);
    expect(blocks[0]).toEqual({ kind: "prose", text: "Debate closed." });
    expect(blocks[1]).toEqual({ kind: "motion", motionIndex: 0 });
  });

  it("tier 3 keeps untimestamped content at the end rather than dropping it", () => {
    const n = narratives({
      discussion: {
        events: [
          { type: "discussion", voice: "unknown", timestamp: null, text: "Something with no clock." },
          { type: "presentation", voice: "staff", timestamp: "00:02:00", text: "Staff presented." },
        ],
      },
    });
    const blocks = renderTier(3, n, []);
    expect(blocks.map((b) => (b.kind === "prose" ? b.text : "MOTION"))).toEqual([
      "Staff presented.",
      "Something with no clock.",
    ]);
  });

  it("renders motions even when narratives are null at a prose tier", () => {
    expect(renderTier(2, null, [motion()])).toEqual([{ kind: "motion", motionIndex: 0 }]);
  });
});

describe("groupBlocks", () => {
  it("joins consecutive prose and leaves motions standing alone", () => {
    const grouped = groupBlocks([
      { kind: "prose", text: "One." },
      { kind: "prose", text: "Two." },
      { kind: "motion", motionIndex: 0 },
      { kind: "prose", text: "Three." },
    ]);
    expect(grouped).toEqual([
      { kind: "prose", text: "One. Two." },
      { kind: "motion", motionIndex: 0 },
      { kind: "prose", text: "Three." },
    ]);
  });
});

describe("coerceNarratives", () => {
  const valid = {
    discussion: { events: [{ type: "question", voice: "member", timestamp: "00:01:00", text: "A member asked." }] },
    summary: { points: ["One point.", "Two points."] },
    topic: { text: "A topic sentence." },
  };

  it("accepts a well-formed response", () => {
    const result = coerceNarratives(valid);
    expect(result.ok).toBe(true);
  });

  it("builds Narratives in tier order so constrained decoding is not re-ordered", () => {
    const result = coerceNarratives(valid);
    if (!result.ok) throw new Error("expected ok");
    expect(Object.keys(result.narratives)).toEqual(["discussion", "summary", "topic"]);
  });

  it("keeps a one-point summary rather than rejecting the item or inventing a second", () => {
    const result = coerceNarratives({ ...valid, summary: { points: ["Only one thing was said."] } });
    if (!result.ok) throw new Error("expected ok");
    expect(result.narratives.summary.points).toEqual(["Only one thing was said."]);
  });

  it("trims a summary past 3 sentences, and past 60 words, whole sentences at a time", () => {
    const five = coerceNarratives({ ...valid, summary: { points: ["a.", "b.", "c.", "d.", "e."] } });
    if (!five.ok) throw new Error("expected ok");
    expect(five.narratives.summary.points).toEqual(["a.", "b.", "c."]);
    expect(five.trimmed).toBeGreaterThanOrEqual(2);

    const long = `${"word ".repeat(28)}end.`; // 29 words each; three = 87 > 60
    const wordy = coerceNarratives({ ...valid, summary: { points: [long, long, long] } });
    if (!wordy.ok) throw new Error("expected ok");
    // Drops to the 2-sentence minimum, never below it.
    expect(wordy.narratives.summary.points).toHaveLength(2);
  });

  it("REJECTS an empty summary", () => {
    expect(coerceNarratives({ ...valid, summary: { points: [] } })).toMatchObject({
      ok: false,
      failure: { reason: "missing-tier" },
    });
  });

  it("REJECTS a missing or empty topic", () => {
    expect(coerceNarratives({ ...valid, topic: { text: "  " } })).toMatchObject({
      ok: false,
      failure: { reason: "missing-tier" },
    });
  });

  it("REJECTS a discussion with no usable events", () => {
    expect(coerceNarratives({ ...valid, discussion: { events: [{ text: "" }] } })).toMatchObject({
      ok: false,
      failure: { reason: "empty-narrative" },
    });
  });

  it("defaults an unrecognised type/voice rather than rejecting the item", () => {
    const result = coerceNarratives({
      ...valid,
      discussion: { events: [{ type: "nonsense", voice: "robot", timestamp: null, text: "Something happened." }] },
    });
    if (!result.ok) throw new Error("expected ok");
    expect(result.narratives.discussion.events[0]).toMatchObject({ type: "discussion", voice: "unknown" });
  });

  it("reports run-ons for review instead of rejecting the record over prose style", () => {
    const long = `${"word ".repeat(MAX_SENTENCE_WORDS + 5)}end`;
    const result = coerceNarratives({ ...valid, topic: { text: long } });
    if (!result.ok) throw new Error("expected ok");
    expect(result.runOns).toHaveLength(1);
  });

  it("rejects a non-object", () => {
    expect(coerceNarratives(null)).toMatchObject({ ok: false, failure: { reason: "not-an-object" } });
  });
});

describe("isRunOn", () => {
  it("is false at the ceiling and true past it", () => {
    expect(isRunOn("word ".repeat(MAX_SENTENCE_WORDS))).toBe(false);
    expect(isRunOn("word ".repeat(MAX_SENTENCE_WORDS + 1))).toBe(true);
  });
});

describe("isConsentAgendaSection", () => {
  it("matches the names districts actually use", () => {
    expect(isConsentAgendaSection("6. Consent Agenda")).toBe(true);
    expect(isConsentAgendaSection("Consent Calendar")).toBe(true);
    expect(isConsentAgendaSection("CONSENT ITEMS")).toBe(true);
  });

  it("does not match an ordinary section", () => {
    expect(isConsentAgendaSection("5. Discussion Items")).toBe(false);
    expect(isConsentAgendaSection("Action Items")).toBe(false);
  });

  it("requires a word boundary, so a substring does not trigger it", () => {
    // A false positive silences narratives; the word boundary is what keeps
    // "consented" or "Consentino" from doing that.
    expect(isConsentAgendaSection("Report on Parental Consentino Award")).toBe(false);
  });
});

describe("renderTierHtml", () => {
  it("wraps prose in paragraphs and bolds the motion", () => {
    const html = renderTierHtml(1, narratives(), [motion()]);
    expect(html).toContain("<p>The board considered the roof replacement bid.</p>");
    expect(html).toContain("<strong>");
    expect(html).toContain("Moved by Hartley.");
    expect(html).toContain("Seconded by Osei.");
  });

  it("renders the vote verdict and tally", () => {
    const html = renderTierHtml(0, null, [
      motion({
        voteResult: {
          result: "FAILED",
          votesFor: 3,
          votesAgainst: 4,
          abstentions: 1,
          details: "",
        },
      }),
    ]);
    expect(html).toContain("Motion failed 3-4, 1 abstaining.");
  });

  it("ESCAPES model-supplied text rather than rendering it as markup", () => {
    const html = renderTierHtml(1, narratives({ topic: { text: "<script>alert(1)</script>" } }), []);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("escapes inside the motion sentence too", () => {
    const html = renderTierHtml(0, null, [motion({ movedBy: '<img src=x onerror="y">' })]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("tier 0 with no motions renders nothing", () => {
    expect(renderTierHtml(0, narratives(), [])).toBe("");
  });
});

describe("notesAreUnedited", () => {
  const motions = [motion()];

  it("treats empty notes as safe to replace", () => {
    expect(notesAreUnedited("", narratives(), motions)).toBe(true);
  });

  it("recognises every tier's own rendering as untouched", () => {
    for (const tier of [0, 1, 2, 3] as const) {
      const html = renderTierHtml(tier, narratives(), motions);
      expect(notesAreUnedited(html, narratives(), motions)).toBe(true);
    }
  });

  it("ignores whitespace an editor reintroduces on a round trip", () => {
    const html = renderTierHtml(2, narratives(), motions);
    expect(notesAreUnedited(`\n  ${html.replace(/></g, ">\n<")}  \n`, narratives(), motions)).toBe(true);
  });

  it("detects that she has written something of her own", () => {
    expect(notesAreUnedited("<p>My own wording entirely.</p>", narratives(), motions)).toBe(false);
  });

  it("detects an edit to an inserted tier", () => {
    const edited = renderTierHtml(2, narratives(), motions).replace("presented", "PRESENTED at length");
    expect(notesAreUnedited(edited, narratives(), motions)).toBe(false);
  });
});

describe("segmentedItemsToMinutesOutput", () => {
  const item = {
    agendaItemId: "item-1",
    sectionId: "sec-1",
    itemTitle: "A. Roof Bid",
    narratives: narratives(),
    motions: [motion()],
    publicComments: [],
    followUp: [],
    defaultTier: 2 as const,
  };

  it("renders the item's DEFAULT tier into summary", () => {
    const out = segmentedItemsToMinutesOutput([item]);
    expect(out.agendaItems[0].summary).toBe(
      "Staff presented the bid. The board asked about the warranty."
    );
  });

  it("keeps motions on their own field instead of folding them into the prose", () => {
    // The drawer renders motions itself; folding them in prints each twice.
    const out = segmentedItemsToMinutesOutput([item]);
    expect(out.agendaItems[0].motions).toHaveLength(1);
    expect(out.agendaItems[0].summary).not.toContain("Moved by");
  });

  it("carries the ids the bindings matcher needs", () => {
    const out = segmentedItemsToMinutesOutput([item]);
    expect(out.agendaItems[0].agendaItemId).toBe("item-1");
    expect(out.agendaItems[0].sectionId).toBe("sec-1");
    expect(out.agendaItems[0].title).toBe("A. Roof Bid");
  });

  it("gives a tier-0 item an empty summary but keeps its motions", () => {
    const out = segmentedItemsToMinutesOutput([
      { ...item, narratives: null, defaultTier: 0 as const },
    ]);
    expect(out.agendaItems[0].summary).toBe("");
    expect(out.agendaItems[0].motions).toHaveLength(1);
  });

  it("never invents speakers — voice is a class, not a name", () => {
    const out = segmentedItemsToMinutesOutput([item]);
    expect(out.agendaItems[0].speakers).toEqual([]);
  });

  it("carries the source window to the drawer, on items and section blocks alike", () => {
    const sourceWindow = { startMs: 60_000, endMs: 300_000, precision: "own" as const };
    const sectionBlock = {
      ...item,
      agendaItemId: "",
      narratives: null,
      defaultTier: 0 as const,
      fromTranscript: true,
      structuralSummary: "Consent agenda adopted.",
      sourceWindow: { ...sourceWindow, precision: "section" as const },
    };
    const out = segmentedItemsToMinutesOutput([{ ...item, sourceWindow }, sectionBlock]);
    expect(out.agendaItems[0].sourceWindow).toEqual({ ...sourceWindow, anchorMs: 120_000 });
    expect(out.agendaItems[1].sourceWindow?.precision).toBe("section");
  });

  it("recovers the AI's placement for runs stored before it was kept", () => {
    // An item's own window opens ITEM_LEAD_IN_MS (60s) before its placement…
    const own = segmentedItemsToMinutesOutput([
      { ...item, sourceWindow: { startMs: 690_000, endMs: 810_000, precision: "own" as const } },
    ]);
    expect(own.agendaItems[0].sourceWindow?.anchorMs).toBe(750_000);
    // …a section's (and an item borrowing it) LEAD_IN_MS (90s).
    const borrowed = segmentedItemsToMinutesOutput([
      { ...item, sourceWindow: { startMs: 690_000, endMs: 900_000, precision: "section" as const } },
    ]);
    expect(borrowed.agendaItems[0].sourceWindow?.anchorMs).toBe(780_000);
    // A window clamped at 0:00 hides how much was cut: no placement.
    const clamped = segmentedItemsToMinutesOutput([
      { ...item, sourceWindow: { startMs: 0, endMs: 60_000, precision: "own" as const } },
    ]);
    expect(clamped.agendaItems[0].sourceWindow).not.toHaveProperty("anchorMs");
    // A stored placement wins.
    const stored = segmentedItemsToMinutesOutput([
      { ...item, sourceWindow: { startMs: 690_000, endMs: 810_000, precision: "own" as const, anchorMs: 700_000 } },
    ]);
    expect(stored.agendaItems[0].sourceWindow?.anchorMs).toBe(700_000);
  });

  it("drops a malformed or missing window rather than handing it on", () => {
    const bad = { startMs: 500, endMs: 100, precision: "own" } as never;
    const out = segmentedItemsToMinutesOutput([{ ...item, sourceWindow: bad }, item]);
    expect(out.agendaItems[0]).not.toHaveProperty("sourceWindow");
    expect(out.agendaItems[1]).not.toHaveProperty("sourceWindow");
  });
});

describe("itemSpanWords", () => {
  // A section window holding two items: this item's talk at 60–180s, a
  // sibling's much longer debate at 600s+.
  const segments = [
    { start: 60, text: "staff presented the roof bid" },
    { start: 180, text: "a member asked about the warranty" },
    { start: 200, text: "motion carries" },
    { start: 600, text: "the budget debate ".repeat(200) },
  ];

  it("counts only the words between the item's first and last event, plus the tail", () => {
    // 60s and 180s stamps -> 60..210s: the three short segments, not the debate.
    expect(itemSpanWords(segments, narratives())).toBe(5 + 6 + 2);
  });

  it("stops at the tail rather than running into the next item", () => {
    const tailEnd = 180 + ITEM_SPAN_TAIL_SECONDS;
    expect(segments.filter((s) => s.start > tailEnd && s.start < 600)).toHaveLength(0);
    expect(itemSpanWords(segments, narratives())).toBeLessThan(CHRONOLOGY_WORDS);
  });

  it("returns null with no usable timestamps, so the caller can fall back", () => {
    const untimed = narratives({
      discussion: {
        events: [{ type: "discussion", voice: "unknown", timestamp: null, text: "The board discussed it." }],
      },
    });
    expect(itemSpanWords(segments, untimed)).toBeNull();
  });

  it("returns null for an item with no narratives", () => {
    expect(itemSpanWords(segments, null)).toBeNull();
  });
});

describe("itemVersions", () => {
  it("gives all three versions as prose, so the reviewer picks rather than the model", () => {
    expect(itemVersions(narratives())).toEqual({
      topic: "The board considered the roof replacement bid.",
      summary: "Staff presented the bid. The board asked about the warranty.",
      discussion: "Staff presented the bid. A member asked about the warranty.",
    });
  });

  it("is null for an item that was not discussed", () => {
    expect(itemVersions(null)).toBeNull();
  });

  it("rides along on the flattened drawer output", () => {
    const out = segmentedItemsToMinutesOutput([
      {
        agendaItemId: "i1",
        sectionId: "s1",
        itemTitle: "Roof bid",
        narratives: narratives(),
        motions: [],
        publicComments: [],
        followUp: [],
        defaultTier: 2,
      },
    ]);
    expect(out.agendaItems[0].versions?.discussion).toContain("A member asked");
  });
});

describe("fitToLimit (tier caps)", () => {
  const text = (s: string) => s;

  it("caps the chronology at 8 sentences and always keeps the last one (the outcome)", () => {
    const events = ["one.", "two.", "three.", "four.", "five.", "six.", "seven.", "eight.", "nine.", "ten: the vote."];
    const { kept, removed } = fitToLimit(events, text, TIER_LIMITS.discussion, true);
    expect(kept).toHaveLength(8);
    expect(kept[kept.length - 1]).toBe("ten: the vote.");
    expect(kept[0]).toBe("one.");
    expect(removed).toBe(2);
  });

  it("trims the chronology to 150 words but not below 4 sentences", () => {
    const s40 = `${"w ".repeat(39)}x.`; // 40 words
    const { kept } = fitToLimit([s40, s40, s40, s40, s40], text, TIER_LIMITS.discussion, true);
    // 5 x 40 = 200 > 150; removing one gives 160, still over, but 4 is the floor.
    expect(kept).toHaveLength(4);
  });

  it("leaves a tier that already fits untouched", () => {
    const { kept, removed } = fitToLimit(["a b c.", "d e f."], text, TIER_LIMITS.summary);
    expect(kept).toEqual(["a b c.", "d e f."]);
    expect(removed).toBe(0);
  });
});

describe("discussionLimitFor (tier 3 = the full-detail length)", () => {
  it("matches the full-detail formula's maximums", () => {
    // Same table as minutes_item_narratives in src/ee/ai/prompts.ts.
    expect(discussionLimitFor(10).maxWords).toBe(220);
    expect(discussionLimitFor(15).maxWords).toBe(330);
    expect(discussionLimitFor(20).maxWords).toBe(440);
    expect(discussionLimitFor(30).maxWords).toBe(FULL_MAX_WORDS);
    expect(discussionLimitFor(90).maxWords).toBe(FULL_MAX_WORDS);
  });

  it("asks for at least 80% of the target above the floor", () => {
    expect(discussionLimitFor(10).minWords).toBe(160);
    expect(discussionLimitFor(30).minWords).toBe(320);
  });

  it("never drops below the old tier-3 cap, so it is never shorter than the summary", () => {
    expect(discussionLimitFor(3)).toEqual(TIER_LIMITS.discussion);
    expect(discussionLimitFor(null)).toEqual(TIER_LIMITS.discussion);
    expect(discussionLimitFor(0)).toEqual(TIER_LIMITS.discussion);
  });

  it("has no sentence ceiling above the floor", () => {
    expect(discussionLimitFor(30).maxSentences).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("coerceNarratives sizes tier 3 by how long the item ran", () => {
  const sentence = (n: number) => `${"w ".repeat(19)}x${n}.`; // 20 words
  const raw = (stamps: Array<string | null>) => ({
    discussion: {
      events: stamps.map((timestamp, i) => ({ type: "discussion", voice: "member", timestamp, text: sentence(i) })),
    },
    summary: { points: ["One point here.", "Another point here."] },
    topic: { text: "The board considered the bus contract." },
  });

  it("keeps a 15-event, 300-word chronology of a 30-minute item whole", () => {
    const stamps = Array.from({ length: 15 }, (_, i) => `00:${String(10 + i * 2).padStart(2, "0")}:00`);
    expect(eventSpanMinutes(raw(stamps).discussion.events as never)).toBeCloseTo(28.5);
    const result = coerceNarratives(raw(stamps));
    expect(result.ok && result.narratives.discussion.events).toHaveLength(15);
  });

  it("still trims a short item to the floor", () => {
    // 10 events x 20 words = 200 in ~2 minutes: 8 sentences, then 150 words.
    const stamps = Array.from({ length: 10 }, (_, i) => `00:10:${String(i * 5).padStart(2, "0")}`);
    const result = coerceNarratives(raw(stamps));
    expect(result.ok && result.narratives.discussion.events).toHaveLength(7);
  });

  it("falls back to the item's window when the events carry no timestamps", () => {
    const stamps = Array.from({ length: 15 }, () => null);
    const without = coerceNarratives(raw(stamps));
    const withWindow = coerceNarratives(raw(stamps), 30);
    expect(without.ok && without.narratives.discussion.events).toHaveLength(7);
    expect(withWindow.ok && withWindow.narratives.discussion.events).toHaveLength(15);
  });
});

describe("segmentedItemsToMinutesOutput — what the drawer lists", () => {
  const base = {
    sectionId: "s8",
    publicComments: [],
    followUp: [],
    defaultTier: 0 as const,
  };

  it("leaves out an item with no discussion, no motion and no public comment", () => {
    const out = segmentedItemsToMinutesOutput([
      { ...base, agendaItemId: "i1", itemTitle: "8-A. Field Trip", narratives: null, motions: [] },
      { ...base, agendaItemId: "i2", itemTitle: "8-B. Parking Lot Bid", narratives: narratives(), motions: [] },
    ]);
    expect(out.agendaItems.map((a) => a.title)).toEqual(["8-B. Parking Lot Bid"]);
  });

  it("keeps an item that had a vote but no discussion, with no versions to show", () => {
    const out = segmentedItemsToMinutesOutput([
      { ...base, agendaItemId: "i1", itemTitle: "4-A. Handbook", narratives: null, motions: [motion()] },
    ]);
    expect(out.agendaItems).toHaveLength(1);
    expect(out.agendaItems[0].versions).toBeNull();
    expect(out.agendaItems[0].motions).toHaveLength(1);
  });

  it("titles a section-level block with the section title so the drawer binds it to the section", () => {
    const out = segmentedItemsToMinutesOutput([
      {
        ...base,
        agendaItemId: "",
        itemTitle: "8. Consent Agenda",
        narratives: null,
        motions: [motion({ text: "Motion to approve the consent agenda." })],
        fromTranscript: true,
        structuralSummary: "The Board approved the consent agenda.",
      },
    ]);
    expect(out.agendaItems[0]).toMatchObject({
      title: "8. Consent Agenda",
      sectionTitle: "8. Consent Agenda",
      summary: "The Board approved the consent agenda.",
    });
    expect(out.agendaItems[0].versions).toBeUndefined();
  });
});

describe("minutesOutputFromJobResult", () => {
  // AI Minutes Review read only the classic shape, so a meeting whose run was
  // segmented showed AI minutes in the drawer and "none generated" in review.
  it("reads a segmented run, flattened to each item's default tier", () => {
    const result = JSON.stringify({
      kind: "segmented",
      model: "m1",
      items: [
        {
          agendaItemId: "item-1",
          sectionId: "sec-1",
          itemTitle: "A. Roof Bid",
          narratives: narratives(),
          motions: [motion()],
          publicComments: [],
          followUp: [],
          defaultTier: 2,
        },
      ],
    });
    const record = minutesOutputFromJobResult(result);
    expect(record?.segmented).toBe(true);
    expect(record?.model).toBe("m1");
    expect(record?.minutesOutput.agendaItems).toHaveLength(1);
    // No transcriptId stored (a run from before it was recorded) reads as null.
    expect(record?.transcriptId).toBeNull();
  });

  it("returns the transcript a segmented run read", () => {
    const record = minutesOutputFromJobResult(
      JSON.stringify({ kind: "segmented", transcriptId: "t-1", items: [] })
    );
    expect(record?.transcriptId).toBe("t-1");
  });

  it("reads a classic run", () => {
    const record = minutesOutputFromJobResult(
      JSON.stringify({ minutesOutput: { agendaItems: [] }, model: "m2" })
    );
    expect(record).toEqual({
      minutesOutput: { agendaItems: [] },
      model: "m2",
      segmented: false,
      transcriptId: null,
    });
  });

  it("returns null for a legacy plain-string result or unparseable JSON", () => {
    expect(minutesOutputFromJobResult("Minutes of the meeting…")).toBeNull();
    expect(minutesOutputFromJobResult(JSON.stringify({ minutesOutput: null }))).toBeNull();
  });
});
