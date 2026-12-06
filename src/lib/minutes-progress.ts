/**
 * Live progress for an AI Minute Maker run, carried in `jobs.step`.
 *
 * The column already names the phase a run is in ("resolve-transcript",
 * "align-sections", …). The two long phases of the segmented workflow also
 * carry counts, in one short string:
 *
 *   aligning:5/11:20/44   sections / items the alignment has placed so far
 *   writing:4/11:18/37    sections / items whose minutes are written
 *
 * A string in an existing varchar(64) rather than a new column: it needed no
 * migration, and nothing else reads `step` for AUTO_MINUTES jobs.
 *
 * `writing` counts are bumped by a single UPDATE that computes the new value
 * from the stored one (see `bumpMinutesProgress` in the workflow), so four
 * sections finishing at once cannot lose a count. A retried durable step can
 * count twice; the UPDATE clamps at the total, so the worst case is a count
 * that briefly runs ahead of the work, never past it. `aligning` counts come
 * from the alignment's own answer as it streams, and are simply overwritten.
 *
 * Plain module, no server-only imports: the banner parses what the workflow
 * writes, from the same definition.
 */

export interface ProgressCount {
  done: number;
  total: number;
}

export interface StepCounts {
  sections: ProgressCount;
  items: ProgressCount;
}

export const WRITING_STEP_PREFIX = "writing:";
export const ALIGNING_STEP_PREFIX = "aligning:";

function formatCounts(prefix: string, p: StepCounts): string {
  return `${prefix}${p.sections.done}/${p.sections.total}:${p.items.done}/${p.items.total}`;
}

export const formatWritingStep = (p: StepCounts) => formatCounts(WRITING_STEP_PREFIX, p);
export const formatAligningStep = (p: StepCounts) => formatCounts(ALIGNING_STEP_PREFIX, p);

function parseCount(raw: string | undefined): ProgressCount | null {
  const m = raw?.match(/^(\d+)\/(\d+)$/);
  if (!m) return null;
  const total = Number(m[2]);
  return { done: Math.min(Number(m[1]), total), total };
}

function parseCounts(prefix: string, step: string | null | undefined): StepCounts | null {
  if (!step?.startsWith(prefix)) return null;
  const [, sections, items] = step.split(":");
  const s = parseCount(sections);
  const i = parseCount(items);
  return s && i ? { sections: s, items: i } : null;
}

export const parseWritingStep = (step: string | null | undefined) =>
  parseCounts(WRITING_STEP_PREFIX, step);
export const parseAligningStep = (step: string | null | undefined) =>
  parseCounts(ALIGNING_STEP_PREFIX, step);

/** The request's source, from the job payload's `inputType`. */
export type MinutesInputType = "audio" | "video" | "transcript" | "previous";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function countsPhrase({ sections, items }: StepCounts): string {
  const sectionPart = `${sections.done} of ${plural(sections.total, "section")}`;
  return items.total > 0 ? `${sectionPart} · ${items.done} of ${plural(items.total, "item")}` : sectionPart;
}

/**
 * Silent phases get several lines, shown in turn (see STATUS_LINE_ROTATE_MS)
 * and parked on the last rather than looping. The alignment reads a two-hour
 * transcript in one call and says nothing until it starts answering; one
 * sentence sitting there for most of a minute read as stuck. Each line names
 * something that call is actually doing.
 */
const ALIGNING_LINES = [
  "Reading through the whole transcript…",
  "Finding where each agenda section begins…",
  "Matching agenda items to the discussion…",
  "Checking for sections taken out of order…",
  "Still matching — a long meeting takes a minute or so…",
];

function transcriptLines(inputType: MinutesInputType | null): string[] {
  switch (inputType) {
    case "video":
      return ["Fetching the YouTube captions…"];
    case "audio":
      return [
        "Transcribing the audio…",
        "Transcribing — a long recording can take a few minutes…",
        "Still transcribing — this is the slowest step for a long meeting…",
      ];
    case "previous":
      return ["Loading the transcript from the last run…"];
    case "transcript":
      return ["Reading the transcript…"];
    default:
      return ["Preparing the transcript…"];
  }
}

/** How long each line of a multi-line phase stays up. */
export const STATUS_LINE_ROTATE_MS = 7_000;

/**
 * The lines under "Generating AI minutes" for a run in this step, in order.
 * Empty when there is nothing more specific to say than the caption does.
 */
export function minutesStatusLines(
  step: string | null | undefined,
  inputType: MinutesInputType | null,
): string[] {
  const writing = parseWritingStep(step);
  if (writing) return [`Writing the minutes — ${countsPhrase(writing)}`];
  const aligning = parseAligningStep(step);
  if (aligning) return [`Matching the agenda to the recording — found ${countsPhrase(aligning)}`];
  switch (step) {
    case null:
    case undefined:
    case "":
      return ["Starting…"];
    case "resolve-transcript":
      return transcriptLines(inputType);
    case "load-agenda":
      return ["Reading the agenda…"];
    case "align-sections":
      return ALIGNING_LINES;
    // Single-pass pipeline (and the segmented run's fallback to it).
    case "generate-minutes":
      return ["Writing the minutes…"];
    case "assemble":
    case "build-docx":
    case "save-result":
      return ["Putting the minutes together…"];
    case "send-email":
      return ["Sending the email…"];
    default:
      return [];
  }
}

/** Share of a counted phase done, 0–1, from the item count (finer than
 *  sections), or null outside those phases. */
export function stepFraction(step: string | null | undefined): number | null {
  const counts = parseWritingStep(step) ?? parseAligningStep(step);
  if (!counts) return null;
  const { sections, items } = counts;
  if (items.total > 0) return items.done / items.total;
  return sections.total > 0 ? sections.done / sections.total : null;
}
