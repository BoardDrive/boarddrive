/**
 * Four-tier item narratives — the pure half.
 *
 * Design: docs/segmented-minutes.md. Read it before changing anything here;
 * the reasoning behind the tier boundaries, the field order, and the
 * array-length-instead-of-sentence-count rule lives there rather than being
 * repeated in full.
 *
 * Split the same way segmentation.ts is split, and for the same reason: the
 * judgement call is one model call in ../ai/openai-compat.ts, and everything
 * that decides what a tier MEANS — which one an item defaults to, what each
 * renders as, what counts as a valid response — is ordinary functions over
 * ordinary data, testable without a model, a database, or a tenant.
 *
 * ── What is deliberately NOT here ───────────────────────────────────
 *
 * Motion attribution. `docs/segmented-minutes.md` proposed dropping
 * `movedBy`/`secondedBy` from model output on the grounds that diarization
 * mis-attributes and the legally load-bearing answer comes from
 * `itemMinutes.motionByUserId` instead. That was overruled: the existing
 * pipeline produces those fields today and districts read them, so dropping
 * them would regress a working surface. `MinutesMotion` is reused unchanged
 * (see `ItemRecord.motions`) rather than redefined without them.
 *
 * The narrative half still follows the doc: prose stays unattributed, and
 * `voice` carries member/staff/public instead of a name. Those are different
 * claims — "a member asked" is a classification the model gets right far more
 * often than identity, and it is what most districts' minutes already read
 * like.
 */
import { parseSourceWindow, type SourceWindow } from "@/lib/minutes-source-window";
import { ITEM_LEAD_IN_MS, LEAD_IN_MS } from "./segmentation";
import type {
  MinutesMotion,
  MinutesPublicComment,
  MinutesFollowUp,
  MinutesAgendaItem,
  MinutesOutput,
} from "@/ee/ai/minutes-shared";

/**
 * 0 is a STATE, not a length: nothing was discussed. Approval of prior
 * minutes, a consent agenda, adjournment. Forcing a sentence there invents a
 * record rather than shortening one.
 */
export const TIERS = [0, 1, 2, 3] as const;
export type Tier = (typeof TIERS)[number];

export type DiscussionEventType =
  | "presentation"
  | "question"
  | "response"
  | "concern"
  | "publicComment"
  | "discussion";

/** Who spoke, to the only precision worth asserting. Never a name. */
export type DiscussionVoice = "member" | "staff" | "public" | "unknown";

export interface DiscussionEvent {
  type: DiscussionEventType;
  voice: DiscussionVoice;
  /** HH:MM:SS. The join key tier 3 merges motions on; null when unknown. */
  timestamp: string | null;
  /** One sentence, already reading as minutes prose. */
  text: string;
}

/**
 * All three narratives for one item.
 *
 * FIELD ORDER IS LOAD-BEARING — do not alphabetise, do not "tidy". Constrained
 * decoding emits properties in schema order, and a model asked for three
 * narratives in one response pads the short one into the long one when the
 * short one comes first. Emitting `discussion` first makes tiers 2 and 1
 * compressions of a complete record instead of expansions of a thin one.
 */
export interface Narratives {
  discussion: { events: DiscussionEvent[] };
  summary: { points: string[] };
  topic: { text: string };
}

export interface ItemRecord {
  /** Known at dispatch. Never read back from model output — the caller knows
   *  which item it asked about. */
  agendaItemId: string;
  /** null === tier 0: nothing was discussed. */
  narratives: Narratives | null;
  /** Unchanged `MinutesMotion`, attribution included — see the file header. */
  motions: MinutesMotion[];
  publicComments: MinutesPublicComment[];
  followUp: MinutesFollowUp[];
}

/**
 * How long each tier may be — the district's house rule for AI minutes.
 *
 *   Tier 1 (topic)       1 sentence,     10–20 words
 *   Tier 2 (summary)     2–3 sentences,  20–60 words
 *   Tier 3 (discussion)  scales with discussion time — see `discussionLimitFor`;
 *                        4–8 sentences, 40–150 words is its floor
 *
 * Asked for in the prompt AND enforced here, because a model told "2-3
 * sentences" with a lot to say will overshoot. Enforcement only ever REMOVES
 * whole sentences (see `fitToLimit`); it never cuts one mid-way and never
 * pads. So the maximums are hard and the minimums are a request: a short item
 * that genuinely supports one point gets one point, not an invented second.
 *
 * Tier 3 used to be uncapped (docs/segmented-minutes.md explains the original
 * reasoning), then capped at 100 words, then sized to the one-version
 * Detailed length (0.67 x 20 words a minute, 335 max). It now uses the full
 * 20 words a minute — the length the standalone board-minutes tool's output
 * actually lands at, which secretaries compared it against and preferred.
 * `TIER_LIMITS.discussion` is what it never drops below.
 */
export const TIER_LIMITS = {
  topic: { minSentences: 1, maxSentences: 1, minWords: 10, maxWords: 20 },
  summary: { minSentences: 2, maxSentences: 3, minWords: 20, maxWords: 60 },
  discussion: { minSentences: 4, maxSentences: 8, minWords: 40, maxWords: 150 },
} as const;

/**
 * Tier 3's budget for an item discussed for `minutes` — the full-detail
 * formula (`meeting_minutes_legal` in src/ee/ai/prompts.ts, multiplier 1.0):
 *
 *   ≤ 20 minutes   target = minutes × 20 words, maximum target + 10%
 *   > 20 minutes   target = 400 words, maximum 500
 *
 * Deliberately longer than the one-version Detailed run (0.67 of this). The
 * model writes past the Detailed numbers anyway when nothing trims it, and
 * that untrimmed length is what districts compared this tier against; this is
 * the only tier that is trimmed, so its cap has to sit where the good output
 * already is. The prompt text (`minutes_item_narratives`) and the per-call
 * reminder in src/ee/ai/minutes-ai.ts state the same numbers — change all
 * three together.
 *
 * Floored at `TIER_LIMITS.discussion`: a three-minute item would otherwise get
 * a 66-word chronology, barely longer than the 60-word summary beside it.
 * Unknown duration gets the floor too. Above the floor there is no sentence
 * ceiling — one event is one sentence, so a sentence cap would be a second,
 * tighter word cap.
 */
export const FULL_WORDS_PER_MINUTE = 20;
export const FULL_FLAT_AFTER_MINUTES = 20;
export const FULL_FLAT_TARGET_WORDS = 400;
export const FULL_MAX_WORDS = 500;

export function discussionLimitFor(minutes: number | null | undefined): {
  minSentences: number;
  maxSentences: number;
  minWords: number;
  maxWords: number;
} {
  const floor = TIER_LIMITS.discussion;
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return { ...floor };
  const flat = minutes > FULL_FLAT_AFTER_MINUTES;
  const target = flat ? FULL_FLAT_TARGET_WORDS : minutes * FULL_WORDS_PER_MINUTE;
  const maxWords = flat ? FULL_MAX_WORDS : Math.round(target * 1.1);
  if (maxWords <= floor.maxWords) return { ...floor };
  return {
    minSentences: floor.minSentences,
    maxSentences: Number.POSITIVE_INFINITY,
    minWords: Math.max(floor.minWords, Math.round(target * 0.8)),
    maxWords,
  };
}

/**
 * How long the chronology says the item ran: first stamp to last, plus the
 * close-out tail. null with fewer than two usable stamps — one stamp is a
 * moment, not a duration.
 */
export function eventSpanMinutes(events: readonly DiscussionEvent[]): number | null {
  const seconds = events
    .map((e) => clockToSeconds(e.timestamp))
    .filter((s) => s !== Number.MAX_SAFE_INTEGER);
  if (seconds.length < 2) return null;
  return (Math.max(...seconds) - Math.min(...seconds) + ITEM_SPAN_TAIL_SECONDS) / 60;
}

/** Tier 2's point count, kept as named exports for existing callers. */
export const SUMMARY_POINTS_MIN = TIER_LIMITS.summary.minSentences;
export const SUMMARY_POINTS_MAX = TIER_LIMITS.summary.maxSentences;

/**
 * Flags a single run-on sentence for review.
 *
 * Separate from TIER_LIMITS: those bound each tier's total, this catches one
 * sentence stuffed with semicolons to fit more under a sentence count. Reported,
 * never trimmed — cutting inside a sentence would change what it says.
 */
export const MAX_SENTENCE_WORDS = 45;

export function isRunOn(sentence: string): boolean {
  return sentence.trim().split(/\s+/).length > MAX_SENTENCE_WORDS;
}

// ---------------------------------------------------------------------------
// Default tier
// ---------------------------------------------------------------------------

/**
 * What the item looks like BEFORE any model call — all of it already known.
 * Deliberately no model judgement: the point of a default is to save the
 * secretary twelve choices, and a default that itself needs a model call is
 * one more thing to be wrong and pay for.
 */
export interface TierSignals {
  /** Words of transcript in this item's window, motion text excluded. */
  windowWords: number;
  recommendedActionType?: string;
  /** From the agenda/section shape, not from the transcript. */
  isConsentAgendaItem?: boolean;
  hasFailedMotion?: boolean;
  hasAmendment?: boolean;
  hasSplitVote?: boolean;
  hasPublicComment?: boolean;
}

/**
 * Is this a consent agenda? One motion covers every item under it.
 *
 * Title matching, which is fragile and is the best available signal: nothing
 * in the schema marks a section as consent, and districts name it "Consent
 * Agenda", "Consent Calendar" or "Consent Items". Getting it wrong is not
 * symmetric — a false positive silences narratives the reviewer can regenerate
 * by picking a higher tier, while a false negative produces fifteen items each
 * narrating the same motion, which is the behaviour this exists to prevent.
 *
 * If a `sections.isConsent` column ever lands, read it instead and delete
 * this.
 */
export function isConsentAgendaSection(title: string): boolean {
  return /\bconsent\b/i.test(title);
}

/** Below this, treat the window as empty — nothing was said about this item. */
export const EMPTY_WINDOW_WORDS = 40;

/**
 * Trim a tier to its limits by removing WHOLE sentences.
 *
 * Over the sentence count, the extras go. Over the word ceiling, sentences
 * are removed one at a time until it fits or the minimum count is reached.
 * With `keepLast` (the chronology), removal comes from the middle and the
 * final sentence always survives — the end of a discussion is usually the
 * outcome, and a chronology that stops before it misleads.
 */
export function fitToLimit<T>(
  sentences: readonly T[],
  textOf: (sentence: T) => string,
  limit: { minSentences: number; maxSentences: number; maxWords: number },
  keepLast = false
): { kept: T[]; removed: number } {
  const kept = [...sentences];
  const removeOne = () => {
    if (keepLast && kept.length > 1) kept.splice(kept.length - 2, 1);
    else kept.pop();
  };
  while (kept.length > limit.maxSentences) removeOne();
  const words = () => kept.reduce((n, s) => n + wordCount(textOf(s)), 0);
  while (words() > limit.maxWords && kept.length > limit.minSentences) removeOne();
  return { kept, removed: sentences.length - kept.length };
}

/** Slack after an item's last narrated event, for the talk that closes it
 *  out (the vote, the chair moving on) which is rarely an event itself. */
export const ITEM_SPAN_TAIL_SECONDS = 30;

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * Words of transcript that belong to ONE item, for `TierSignals.windowWords`.
 *
 * The alignment places sections, not items, so every item in a section is
 * generated from the whole section's window. Counting that window would give
 * each of six items the words of all six discussions — every item in a busy
 * section would clear CHRONOLOGY_WORDS and default to a chronology.
 *
 * The item's own span is recoverable from its chronology: the model stamps
 * each event with the clock time it copied from the transcript, so the first
 * and last stamps bracket where this item was discussed. Returns null when
 * there are no usable stamps, and the caller falls back to an even share of
 * the section.
 */
export function itemSpanWords(
  segments: ReadonlyArray<{ start: number; text: string }>,
  narratives: Narratives | null
): number | null {
  if (!narratives) return null;
  const seconds = narratives.discussion.events
    .map((e) => clockToSeconds(e.timestamp))
    .filter((s) => s !== Number.MAX_SAFE_INTEGER);
  if (!seconds.length) return null;
  const from = Math.min(...seconds);
  const to = Math.max(...seconds) + ITEM_SPAN_TAIL_SECONDS;
  return segments
    .filter((s) => s.start >= from && s.start <= to)
    .reduce((n, s) => n + wordCount(s.text), 0);
}
/** A routine motion with no more talk than this defaults to one sentence. */
export const ROUTINE_MOTION_WORDS = 150;
/** Past this much discussion, a chronology is what the record needs. */
export const CHRONOLOGY_WORDS = 600;

/**
 * The default tier for an item. Table in docs/segmented-minutes.md.
 *
 * Consent-agenda items resolve to 0 ahead of everything else. One motion
 * covers fifteen items, and it belongs to the SECTION; the naive behaviour is
 * fifteen items each claiming the same motion and each narrating it.
 */
export function defaultTierFor(signals: TierSignals): Tier {
  if (signals.isConsentAgendaItem) return 0;
  if (signals.windowWords < EMPTY_WINDOW_WORDS) return 0;

  if (
    signals.hasFailedMotion ||
    signals.hasAmendment ||
    signals.hasSplitVote ||
    signals.hasPublicComment ||
    signals.windowWords > CHRONOLOGY_WORDS
  ) {
    return 3;
  }

  const type = signals.recommendedActionType ?? "MOTION";
  if (type === "STATEMENT" || type === "ROLL_CALL") return 1;

  // An uncontested motion with little said about it. Open question in the
  // design doc: whether this should collapse to 0, since the motion sentence
  // is already generated deterministically from structured fields and "The
  // Board discussed and approved X" directly above "Moved by …, carried 6-1"
  // is restatement. Left at 1 until that is settled — a tier that says one
  // true sentence is recoverable, a missing narrative the secretary did not
  // choose is not.
  if (signals.windowWords < ROUTINE_MOTION_WORDS) return 1;

  return 2;
}

// ---------------------------------------------------------------------------
// Rendering — the model returns structure, TypeScript returns prose
// ---------------------------------------------------------------------------

/**
 * Anything tier 3 places on the timeline: a narrated event, or a motion.
 * Motions are rendered by the caller (the district's own motion sentence
 * already has one definition in src/lib/minutes-sentence.ts and it is not
 * this module's to restate), so they surface here as a marker the caller
 * fills in.
 */
export type RenderedBlock =
  | { kind: "prose"; text: string }
  | { kind: "motion"; motionIndex: number };

/** Seconds, for ordering only. Unparseable or absent sorts last. */
function clockToSeconds(timestamp: string | null): number {
  if (!timestamp) return Number.MAX_SAFE_INTEGER;
  const parts = timestamp.split(":").map((n) => Number(n));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return Number.MAX_SAFE_INTEGER;
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/**
 * Render one tier into ordered blocks.
 *
 * Tier 3 interleaves motions with events BY TIMESTAMP, which is the whole
 * point of the tier: a failed amendment appears inside the deliberation it
 * interrupted rather than appended after it, so "discussion returned to …"
 * reads in the order it happened. Tiers 1 and 2 cannot show that; they put
 * motions after the prose because there is no sequence to preserve.
 *
 * A stable sort keeps same-timestamp events in the order the model emitted
 * them, and everything untimestamped keeps its relative order at the end
 * rather than being dropped.
 */
export function renderTier(
  tier: Tier,
  narratives: Narratives | null,
  motions: readonly MinutesMotion[]
): RenderedBlock[] {
  const motionBlocks: RenderedBlock[] = motions.map((_, index) => ({
    kind: "motion" as const,
    motionIndex: index,
  }));

  if (tier === 0 || !narratives) return motionBlocks;

  if (tier === 1) {
    const text = narratives.topic.text.trim();
    return [...(text ? [{ kind: "prose" as const, text }] : []), ...motionBlocks];
  }

  if (tier === 2) {
    const text = narratives.summary.points.map((p) => p.trim()).filter(Boolean).join(" ");
    return [...(text ? [{ kind: "prose" as const, text }] : []), ...motionBlocks];
  }

  // Tier 3 — merge on the clock.
  const timeline: Array<{ at: number; order: number; block: RenderedBlock }> = [];
  narratives.discussion.events.forEach((event, order) => {
    const text = event.text.trim();
    if (text) timeline.push({ at: clockToSeconds(event.timestamp), order, block: { kind: "prose", text } });
  });
  motions.forEach((motion, index) => {
    timeline.push({
      at: clockToSeconds(motion.timestamp ?? null),
      // Offset so a motion sharing an event's timestamp sorts after it: the
      // motion is what the discussion led to.
      order: narratives.discussion.events.length + index,
      block: { kind: "motion", motionIndex: index },
    });
  });

  return timeline
    .sort((a, b) => (a.at === b.at ? a.order - b.order : a.at - b.at))
    .map((entry) => entry.block);
}

/** Consecutive prose blocks joined into paragraphs, motions left standing
 *  alone — the shape a renderer wants. */
export function groupBlocks(blocks: readonly RenderedBlock[]): RenderedBlock[] {
  const grouped: RenderedBlock[] = [];
  for (const block of blocks) {
    const previous = grouped[grouped.length - 1];
    if (block.kind === "prose" && previous?.kind === "prose") {
      grouped[grouped.length - 1] = { kind: "prose", text: `${previous.text} ${block.text}` };
      continue;
    }
    grouped.push(block);
  }
  return grouped;
}

// ---------------------------------------------------------------------------
// HTML — what the picker inserts
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Names come from the model, so they are joined here rather than trusted to
 *  arrive formatted. */
function motionSentence(motion: MinutesMotion): string {
  const parts: string[] = [escapeHtml(motion.text.trim())];
  if (motion.movedBy) parts.push(`Moved by ${escapeHtml(motion.movedBy)}.`);
  if (motion.secondedBy) parts.push(`Seconded by ${escapeHtml(motion.secondedBy)}.`);
  const vote = motion.voteResult;
  if (vote) {
    const verdict = vote.result === "CARRIED" ? "Motion carried" : "Motion failed";
    const tally = `${vote.votesFor}-${vote.votesAgainst}`;
    const abstentions = vote.abstentions ? `, ${vote.abstentions} abstaining` : "";
    parts.push(`${verdict} ${tally}${abstentions}.`);
  }
  return parts.join(" ");
}

/**
 * The HTML a chosen tier inserts into the secretary's notes.
 *
 * Deliberately the ONLY place a tier becomes markup. The renderer — not the
 * model — decides house style, so every district's minutes read the same way
 * and changing that is a code change rather than a prompt change across three
 * tiers.
 *
 * Motions are bold, matching how a motion already reads in the paper editor
 * and the .docx. The rest is plain paragraphs: minutes are a record, not a
 * document with a design.
 */
export function renderTierHtml(
  tier: Tier,
  narratives: Narratives | null,
  motions: readonly MinutesMotion[]
): string {
  const blocks = groupBlocks(renderTier(tier, narratives, motions));
  return blocks
    .map((block) =>
      block.kind === "prose"
        ? `<p>${escapeHtml(block.text)}</p>`
        : `<p><strong>${motionSentence(motions[block.motionIndex])}</strong></p>`
    )
    .join("");
}

/**
 * Has the secretary edited what was last inserted?
 *
 * Compares `notes` against every tier's rendering rather than against a stored
 * "last inserted tier" marker. That answers the question actually being asked
 * — is this still generated text — instead of trusting a marker that drifts
 * the moment anything writes to `notes` without updating it, and it needs no
 * column.
 *
 * Whitespace-insensitive, because a rich-text editor reformats markup it round
 * trips without the content changing.
 */
export function notesAreUnedited(
  notes: string,
  narratives: Narratives | null,
  motions: readonly MinutesMotion[]
): boolean {
  // Whitespace BETWEEN tags is dropped, not just collapsed: a rich-text
  // editor pretty-prints markup it round trips, so `<p>a</p><p>b</p>` comes
  // back as `<p>a</p>\n<p>b</p>` with nothing about the content changed.
  // Collapsing alone leaves a space between the tags and reads as an edit.
  const normalize = (html: string) =>
    html.replace(/\s+/g, " ").replace(/>\s+</g, "><").trim();
  const current = normalize(notes);
  if (!current) return true; // nothing there to lose
  return TIERS.some((tier) => normalize(renderTierHtml(tier, narratives, motions)) === current);
}

// ---------------------------------------------------------------------------
// Reading a segmented run through the existing AI-minutes surface
// ---------------------------------------------------------------------------

/** One item as the segmented workflow stores it in `jobs.result`. */
export interface SegmentedStoredItem {
  agendaItemId: string;
  sectionId: string;
  itemTitle: string;
  narratives: Narratives | null;
  motions: MinutesMotion[];
  publicComments: MinutesPublicComment[];
  followUp: MinutesFollowUp[];
  defaultTier: Tier;
  /** An entry that is not one of the agenda's items — see
   *  SegmentedMinutesResult. It has no narratives; its summary is the section
   *  record's own. */
  fromTranscript?: boolean;
  structuralSummary?: string;
  /** Where in the recording this entry was written from. Absent on runs from
   *  before it was recorded. See src/lib/minutes-source-window.ts. */
  sourceWindow?: SourceWindow;
}

/**
 * Flatten a segmented run into the `MinutesOutput` shape the AI Minutes
 * drawer already reads.
 *
 * The drawer, the bindings matcher and the .docx all speak `minutesOutput`,
 * and a segmented run that only the picker could read would be invisible in
 * every one of them — including to a district that turned the beta on and
 * then wondered where its minutes went.
 *
 * Lossy ON PURPOSE, and only in one direction: this collapses the three
 * narratives to the ONE at each item's default tier, because `summary` is a
 * single string. Nothing is thrown away — `jobs.result` still holds all three,
 * so the picker can still offer them. This is the reading view.
 */
/**
 * The three versions of an item's narrative, as plain prose, for the AI
 * Minutes drawer to lay side by side. The secretary copies whichever she
 * wants — or pieces of several — so nothing here chooses a length for her.
 * Motions are left out of every version: the drawer renders them itself.
 */
export interface ItemVersions {
  /** Tier 1 — one sentence naming what was discussed. */
  topic: string;
  /** Tier 2 — the 2–4 points, as one paragraph. */
  summary: string;
  /** Tier 3 — the events in order, as one paragraph. */
  discussion: string;
}

function proseOf(tier: Tier, narratives: Narratives): string {
  return renderTier(tier, narratives, [])
    .map((block) => (block.kind === "prose" ? block.text : ""))
    .filter(Boolean)
    .join(" ");
}

export function itemVersions(narratives: Narratives | null): ItemVersions | null {
  if (!narratives) return null;
  return {
    topic: proseOf(1, narratives),
    summary: proseOf(2, narratives),
    discussion: proseOf(3, narratives),
  };
}

/**
 * An item with no discussion, no motion and no public comment has nothing to
 * put in the minutes, and is left out of the drawer entirely rather than
 * listed with a "not discussed" note — a consent agenda's items, a report
 * received without comment. The item itself stays on the agenda and in the
 * editor; only the AI's empty block is skipped.
 */
function hasSomethingToShow(item: SegmentedStoredItem): boolean {
  return (
    !!item.narratives ||
    item.motions.length > 0 ||
    (item.publicComments?.length ?? 0) > 0 ||
    (item.fromTranscript === true && !!item.structuralSummary?.trim())
  );
}

export function segmentedItemsToMinutesOutput(
  items: readonly SegmentedStoredItem[]
): {
  agendaItems: Array<MinutesAgendaItem & { versions?: ItemVersions | null; sourceWindow?: SourceWindow }>;
} {
  return {
    agendaItems: items.filter(hasSomethingToShow).map((item) => {
      const flat = flattenSegmentedItem(item);
      // Re-validated on the way out: jobs.result is stored JSON, and a
      // malformed window should vanish rather than reach the drawer.
      const sourceWindow = withRecoveredAnchor(parseSourceWindow(item.sourceWindow), item);
      return sourceWindow ? { ...flat, sourceWindow } : flat;
    }),
  };
}

/**
 * A run stored before the placement itself was kept has only the padded
 * window. The padding is exact (segmentation.ts: start = max(0, placement −
 * lead-in)), so the placement is the start plus the lead-in — an item's own
 * window used ITEM_LEAD_IN_MS, a section's (which an item without its own
 * borrows) LEAD_IN_MS. A window clamped at 0:00 hides how much was cut, so
 * it gets no placement and the player uses the window as it is.
 */
function withRecoveredAnchor(window: SourceWindow | null, item: SegmentedStoredItem): SourceWindow | null {
  if (!window || window.anchorMs !== undefined || window.startMs <= 0) return window;
  const itemOwn = !item.fromTranscript && window.precision === "own";
  const anchorMs = window.startMs + (itemOwn ? ITEM_LEAD_IN_MS : LEAD_IN_MS);
  return anchorMs <= window.endMs ? { ...window, anchorMs } : window;
}

function flattenSegmentedItem(
  item: SegmentedStoredItem
): MinutesAgendaItem & { versions?: ItemVersions | null } {
  return item.fromTranscript
      ? {
          // No agenda item and no versions: the drawer shows the section
          // record's own summary and the motion(s) under it.
          sectionId: item.sectionId,
          // Set so the drawer binds this block to its SECTION — the binder
          // matches a section by exact sectionTitle. The workflow titles a
          // section-level block with the section's own title for this.
          sectionTitle: item.itemTitle,
          title: item.itemTitle,
          summary: item.structuralSummary ?? "",
          speakers: [],
          keyPoints: [],
          motions: item.motions,
          followUp: item.followUp,
          publicComments: item.publicComments,
        }
      : ({
      // All three, for the drawer. `summary` below stays the default tier
      // for the consumers that read one string.
      versions: itemVersions(item.narratives),
      agendaItemId: item.agendaItemId,
      sectionId: item.sectionId,
      title: item.itemTitle,
      // Prose only. Motions ride the `motions` field, and the drawer renders
      // them itself — folding them into the summary would print each one
      // twice.
      summary: groupBlocks(renderTier(item.defaultTier, item.narratives, []))
        .filter((block) => block.kind === "prose")
        .map((block) => (block.kind === "prose" ? block.text : ""))
        .join(" "),
      // Deliberately empty: `voice` is member/staff/public, never a name, so
      // there are no speakers to list. Inventing them here would reintroduce
      // exactly the attribution the narratives refuse to guess at.
      speakers: [],
      keyPoints: [],
      motions: item.motions,
      followUp: item.followUp,
      publicComments: item.publicComments,
    });
}

/**
 * The minutes record a stored AUTO_MINUTES `jobs.result` holds, whichever
 * shape the run wrote it in: a classic run stores `{ minutesOutput }`, a
 * segmented run stores `{ kind: "segmented", items }` and is flattened to each
 * item's default tier here.
 *
 * Every reader of that column goes through this. The AI Minutes drawer
 * already handled both shapes while AI Minutes Review read only the first, so
 * a meeting with a segmented run showed its AI minutes in the drawer and was
 * told by the review that none had been generated. `null` means there is no
 * structured record — a legacy plain-string result, or unparseable JSON.
 */
export function minutesOutputFromJobResult(result: string): {
  minutesOutput: MinutesOutput;
  model: string | null;
  segmented: boolean;
  /** The stored transcript a segmented run read — what its entries'
   *  `sourceWindow`s point into. Null for single-pass runs. */
  transcriptId: string | null;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as {
    kind?: unknown;
    items?: unknown;
    minutesOutput?: MinutesOutput | null;
    model?: unknown;
    transcriptId?: unknown;
  };
  const model = typeof record.model === "string" ? record.model : null;
  if (record.kind === "segmented" && Array.isArray(record.items)) {
    return {
      minutesOutput: segmentedItemsToMinutesOutput(record.items as SegmentedStoredItem[]),
      model,
      segmented: true,
      transcriptId: typeof record.transcriptId === "string" ? record.transcriptId : null,
    };
  }
  const output = record.minutesOutput;
  if (!output || !Array.isArray(output.agendaItems)) return null;
  return { minutesOutput: output, model, segmented: false, transcriptId: null };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type NarrativesRejection =
  | { reason: "not-an-object"; detail: string }
  | { reason: "missing-tier"; detail: string }
  | { reason: "empty-narrative"; detail: string };

/**
 * Turn a model's raw narratives into `Narratives`, or say why not.
 *
 * Rejection is per ITEM and is not fatal to the run: the caller falls that
 * item back to a lower tier it can trust rather than failing the section, the
 * same way an unusable alignment falls back to single-pass rather than
 * proceeding on a guess.
 *
 * Run-ons are NOT a rejection — a sentence over the ceiling is still a true
 * sentence, and refusing the item over prose style would lose the record to
 * protect the house style. They are returned for review instead.
 */
export function coerceNarratives(
  raw: unknown,
  /** The item's own transcript window, in minutes — used to size tier 3 only
   *  when the events carry too few timestamps to measure it themselves. */
  windowMinutes?: number | null
):
  | { ok: true; narratives: Narratives; runOns: string[]; trimmed: number }
  | { ok: false; failure: NarrativesRejection } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, failure: { reason: "not-an-object", detail: "Narratives was not an object." } };
  }
  const obj = raw as Record<string, unknown>;

  const topicText = (obj.topic as { text?: unknown } | undefined)?.text;
  if (typeof topicText !== "string" || !topicText.trim()) {
    return { ok: false, failure: { reason: "missing-tier", detail: "topic.text missing or empty." } };
  }

  const rawPoints = (obj.summary as { points?: unknown } | undefined)?.points;
  if (!Array.isArray(rawPoints)) {
    return { ok: false, failure: { reason: "missing-tier", detail: "summary.points was not an array." } };
  }
  const allPoints = rawPoints.filter((p): p is string => typeof p === "string" && !!p.trim()).map((p) => p.trim());
  if (!allPoints.length) {
    return { ok: false, failure: { reason: "missing-tier", detail: "summary.points was empty." } };
  }
  const fittedPoints = fitToLimit(allPoints, (p) => p, TIER_LIMITS.summary);
  const points = fittedPoints.kept;

  const rawEvents = (obj.discussion as { events?: unknown } | undefined)?.events;
  if (!Array.isArray(rawEvents)) {
    return { ok: false, failure: { reason: "missing-tier", detail: "discussion.events was not an array." } };
  }
  const events: DiscussionEvent[] = [];
  for (const candidate of rawEvents) {
    if (!candidate || typeof candidate !== "object") continue;
    const e = candidate as Record<string, unknown>;
    const text = typeof e.text === "string" ? e.text.trim() : "";
    if (!text) continue;
    events.push({
      type: isEventType(e.type) ? e.type : "discussion",
      voice: isVoice(e.voice) ? e.voice : "unknown",
      timestamp: typeof e.timestamp === "string" && e.timestamp.trim() ? e.timestamp.trim() : null,
      text,
    });
  }
  if (!events.length) {
    return {
      ok: false,
      failure: { reason: "empty-narrative", detail: "discussion.events had no usable entries." },
    };
  }
  const fittedEvents = fitToLimit(
    events,
    (e) => e.text,
    discussionLimitFor(eventSpanMinutes(events) ?? windowMinutes),
    true
  );

  const topic = topicText.trim();
  const runOns = [...points, ...fittedEvents.kept.map((e) => e.text), topic].filter(isRunOn);
  // The topic is one sentence and cannot be trimmed without cutting it, so an
  // over-long one is reported rather than altered.
  if (wordCount(topic) > TIER_LIMITS.topic.maxWords && !runOns.includes(topic)) runOns.push(topic);
  return {
    ok: true,
    // Constructed in tier order on purpose — see `Narratives`.
    narratives: {
      discussion: { events: fittedEvents.kept },
      summary: { points },
      topic: { text: topic },
    },
    runOns,
    trimmed: fittedPoints.removed + fittedEvents.removed,
  };
}

function isEventType(value: unknown): value is DiscussionEventType {
  return (
    typeof value === "string" &&
    ["presentation", "question", "response", "concern", "publicComment", "discussion"].includes(value)
  );
}

function isVoice(value: unknown): value is DiscussionVoice {
  return typeof value === "string" && ["member", "staff", "public", "unknown"].includes(value);
}

/**
 * JSON Schema for `Narratives`, in the strict-mode style of
 * MINUTES_OUTPUT_SCHEMA: every property in `required`, `additionalProperties`
 * false, `anyOf: [T, null]` for optionals.
 *
 * Property order matches the interface, and for the same reason — this is the
 * order constrained decoding generates in.
 */
export const NARRATIVES_SCHEMA = {
  type: "object",
  properties: {
    discussion: {
      type: "object",
      properties: {
        events: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: ["presentation", "question", "response", "concern", "publicComment", "discussion"],
              },
              voice: { type: "string", enum: ["member", "staff", "public", "unknown"] },
              timestamp: { anyOf: [{ type: "string" }, { type: "null" }] },
              text: { type: "string" },
            },
            required: ["type", "voice", "timestamp", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["events"],
      additionalProperties: false,
    },
    summary: {
      type: "object",
      properties: { points: { type: "array", items: { type: "string" } } },
      required: ["points"],
      additionalProperties: false,
    },
    topic: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  required: ["discussion", "summary", "topic"],
  additionalProperties: false,
} as const;
