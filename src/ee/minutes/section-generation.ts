/**
 * Generate minutes for ONE agenda section from its own transcript window —
 * the step segmentation.ts exists to feed, and that the "Align agenda
 * sections to the transcript" work deliberately left unbuilt ("Nothing yet
 * calls the alignment from the pipeline itself").
 *
 * ── Why the model's output needs filtering, not just a narrower prompt ────
 *
 * A section's window is padded (LEAD_IN_MS/LEAD_OUT_MS) and, when a
 * neighbouring section could not be placed, absorbs that neighbour's time too
 * (see segmentation.ts). Both are deliberate — losing a boundary word, or
 * losing an unplaced section's content entirely, is worse than a wider
 * window. But it means the transcript slice handed to this call can carry a
 * neighbour's discussion, motion, or vote, and `generateMeetingMinutes` was
 * never built to ignore content it can see: even given only ONE section in
 * its agenda context, it writes minutes for whatever the transcript
 * contains and files the extra under a `sectionTitle` it was never given.
 * Confirmed directly, not hypothesized: a "Discussion Items" window that had
 * absorbed the adjacent, unplaced "Action Items" section's time also
 * absorbed the tail of the Consent Agenda vote before it and the Adjournment
 * after it, and the model returned separate entries for "Consent Agenda" and
 * "Adjournment" alongside the one Discussion Items item that was asked for.
 *
 * A prompt instruction to ignore out-of-scope content could reduce how often
 * that happens, but it would be advisory — the same reasoning the alignment
 * step applies to its own answer (reject rather than trust a fabricated
 * boundary) applies here: `filterToSection` is the enforcement. Anything the
 * model returns that cannot be tied to THIS section's known item ids (or, for
 * a section with no items, its own title) is dropped before a caller ever
 * sees it, deterministically, not on the model's compliance.
 */
import type { MinutesAgendaItem, MinutesDetailLevel, SummarySection, TranscriptSegment } from "@/ee/ai";
import { generateMeetingMinutes } from "@/ee/ai";
import { segmentsInWindow, type SectionWindow } from "./segmentation";

/**
 * Normalize a section title for matching against what the model echoes back
 * on a section-level item (one with no `agendaItemId` — a section with no
 * items of its own, like "Pledge of Allegiance"). Confirmed directly: the
 * model reliably drops the printed "4. " numbering when it repeats a title
 * back, so comparing the raw strings would reject as many real matches as
 * spillover ones. Strip the same prefix on both sides instead of trusting
 * exact text.
 */
export function normalizeSectionTitle(title: string): string {
  return title.replace(/^\s*\d+\.\s*/, "").trim().toLowerCase();
}

export interface SectionItemFilterResult {
  /** Items this section's minutes should carry: its own, plus anything with
   *  no other generation call to land in. */
  kept: MinutesAgendaItem[];
  /** Items belonging to a DIFFERENT PLACED section. Dropped because that
   *  section runs its own call over its own window and will produce them
   *  there — keeping them here would double-count. Not re-attributed: a guess
   *  made from someone else's transcript slice just moves the wrong-boundary
   *  risk instead of removing it. */
  discarded: MinutesAgendaItem[];
}

/**
 * Keep this section's content, and drop only what another section is going to
 * generate for itself.
 *
 * ── Why this is not "keep exactly this section's items" ─────────────
 *
 * That was the first rule here, and it silently destroyed content. A section
 * the alignment could not place gets NO window and no generation call of its
 * own; segmentation.ts handles it by letting its time be absorbed by the
 * neighbouring window, on the stated grounds that "content stays in SOME
 * window, which is the invariant that matters". A filter keyed on "is this
 * item mine" breaks exactly that invariant: the absorbed section's discussion
 * arrives in the neighbour's call, matches neither the neighbour's item ids
 * nor its title, and is dropped — so the only call that could ever have
 * reported it throws it away. Measured on a real transcript, a single model
 * left 2 of 7 sections unplaced on every run, so this was not a rare corner.
 *
 * The rule that actually expresses the intent is about DOUBLE-COUNTING, not
 * ownership. Content is dropped when some other placed section will generate
 * it too. Content belonging to an unplaced section — or to nothing
 * recognisable — has no other home, so it stays here rather than nowhere.
 *
 * Pure: no model call, no I/O. The part of this module worth unit testing
 * directly against hand-built model output, same as `resolveWindows` is the
 * tested part of segmentation.ts.
 *
 * @param otherPlacedSections every OTHER section that got its own window, and
 *   therefore its own call. Sections left unplaced by the alignment must not
 *   appear here — that is precisely what marks their content as homeless and
 *   keeps it.
 */
export function filterToSection(
  items: readonly MinutesAgendaItem[],
  section: Pick<SummarySection, "id" | "title" | "items">,
  otherPlacedSections: readonly Pick<SummarySection, "id" | "title" | "items">[] = []
): SectionItemFilterResult {
  const ownItemIds = new Set(
    section.items.map((item) => item.id).filter((id): id is string => !!id)
  );
  const ownTitle = normalizeSectionTitle(section.title);

  const otherItemIds = new Set<string>();
  const otherSectionIds = new Set<string>();
  const otherTitles = new Set<string>();
  for (const other of otherPlacedSections) {
    for (const item of other.items) if (item.id) otherItemIds.add(item.id);
    if (other.id) otherSectionIds.add(other.id);
    otherTitles.add(normalizeSectionTitle(other.title));
  }

  /**
   * Which section an entry claims, in descending order of how much the claim
   * can be trusted:
   *   1. `agendaItemId` — an id the model copied from the agenda context.
   *   2. `sectionId` — likewise, and the only handle on an entry the model
   *      created from transcript content with no agenda item of its own.
   *   3. `sectionTitle` — a string the model rewrites, kept as a fallback for
   *      output produced before sectionId was asked for (and for any model
   *      that ignores the instruction).
   */
  const kept: MinutesAgendaItem[] = [];
  const discarded: MinutesAgendaItem[] = [];
  for (const item of items) {
    let isOwn: boolean;
    let belongsElsewhere: boolean;

    if (item.agendaItemId) {
      isOwn = ownItemIds.has(item.agendaItemId);
      belongsElsewhere = otherItemIds.has(item.agendaItemId);
    } else if (item.sectionId) {
      isOwn = !!section.id && item.sectionId === section.id;
      belongsElsewhere = otherSectionIds.has(item.sectionId);
    } else {
      const title = normalizeSectionTitle(item.sectionTitle ?? "");
      isOwn = title === ownTitle;
      belongsElsewhere = otherTitles.has(title);
    }

    // Mine, or homeless (an unplaced section's content, which no other call
    // will produce) — keep. Another placed section's — drop, it generates
    // that itself.
    (isOwn || !belongsElsewhere ? kept : discarded).push(item);
  }
  return { kept, discarded };
}

export interface GenerateSectionMinutesArgs {
  meetingTitle: string;
  date: string;
  type: string;
  /** The ONE section to generate for. Only its own items should appear in
   *  the result — anything else the model writes is spillover; see
   *  `filterToSection`. */
  section: SummarySection;
  window: Pick<SectionWindow, "startMs" | "endMs">;
  /** The FULL meeting's segments — sliced to the window internally, so every
   *  section's generation call can share one transcript fetch. */
  segments: readonly TranscriptSegment[];
  /**
   * Every OTHER section the alignment placed. Only these are treated as
   * having a call of their own, so only their content is dropped as
   * double-counting — see `filterToSection`. Omitting a section here (because
   * the alignment could not place it) is what keeps its absorbed content
   * alive in this section's minutes instead of losing it entirely.
   */
  otherPlacedSections?: readonly SummarySection[];
  /**
   * Every section shown to the model, in agenda order, INCLUDING `section`.
   * Defaults to `[section]` alone.
   *
   * The window is padded and overlaps its neighbours, so the model always
   * hears some of their business. Shown only its own section, it had no name
   * or id for that content and invented one — a LHS run filed the consent
   * agenda's own entry under "Discussion Items", and `filterToSection` threw
   * it away. With the neighbours in its agenda, spillover comes back tagged
   * with the neighbour's REAL item and section ids, which `filterToSection`
   * drops (a placed neighbour) or keeps for routing (an unplaced one) by id
   * rather than by a guessed title.
   */
  agendaContext?: readonly SummarySection[];
  detailLevel: MinutesDetailLevel;
  customDictionary?: string[];
  tenantId?: string | null;
}

export interface SectionMinutesResult {
  agendaItems: MinutesAgendaItem[];
  discarded: MinutesAgendaItem[];
  model: string;
}

/**
 * Generate minutes for one section from its own window, then drop anything
 * the model wrote about a neighbour's spilled-over content.
 *
 * Never called with an empty window in normal operation: `resolveWindows`
 * only returns a window for a section it placed, and a placed section's
 * window always contains the segment that placed it. An empty window here
 * means a caller passed the wrong `segments` (a different meeting's, or a
 * stale list) — a bug on the calling side to fix, not a transcript state to
 * degrade gracefully for, the way `alignAgendaToTranscript` degrades a
 * refused model answer.
 */
export async function generateSectionMinutes(
  args: GenerateSectionMinutesArgs
): Promise<SectionMinutesResult | null> {
  const windowSegments = segmentsInWindow(args.segments, args.window);
  if (!windowSegments.length) {
    throw new Error(
      `generateSectionMinutes: window [${args.window.startMs}, ${args.window.endMs}] for ` +
        `"${args.section.title}" contains no transcript segments.`
    );
  }

  const result = await generateMeetingMinutes({
    meetingTitle: args.meetingTitle,
    date: args.date,
    type: args.type,
    sections: args.agendaContext?.length ? [...args.agendaContext] : [args.section],
    transcript: {
      // Unused whenever `segments` is non-empty — buildMinutesUserMessage
      // prefers segments and only falls back to `text` without them. Built
      // anyway so nothing downstream that reads `.text` directly sees a lie.
      text: windowSegments.map((segment) => segment.text).join(" "),
      segments: windowSegments,
      durationSeconds: (args.window.endMs - args.window.startMs) / 1000,
    },
    detailLevel: args.detailLevel,
    customDictionary: args.customDictionary,
    tenantId: args.tenantId,
  }, {
    // One section's motions and votes from its own slice: extraction, not a
    // judgement call. Production section calls at the default spent up to
    // 38,704 tokens and 404 seconds reasoning. See MinutesReasoningEffort.
    reasoningEffort: "low",
  });
  if (!result) return null;

  const { kept, discarded } = filterToSection(
    result.output.agendaItems,
    args.section,
    args.otherPlacedSections ?? []
  );
  if (discarded.length) {
    console.warn(
      `[section-generation] "${args.section.title}": discarded ${discarded.length} item(s) ` +
        `another placed section will generate itself (window spillover) — ` +
        discarded.map((item) => `"${item.sectionTitle ?? item.title}"`).join(", ")
    );
  }
  return { agendaItems: kept, discarded, model: result.model };
}
