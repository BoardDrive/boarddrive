/**
 * How long the one-version AI Minute Maker writes each item's narrative — a
 * district setting rather than a choice made in the Run dialog every time.
 *
 * Two values. "detailed" is the `meeting_minutes_summary` prompt (scales with
 * discussion time, up to 268 words; tier 3 of a segmented run is longer, at
 * the full 20 words a minute — see `discussionLimitFor` in
 * src/ee/minutes/tiers.ts). "brief" is
 * `meeting_minutes_brief` (three sentences at most). The wire values the
 * generate-minutes pipeline takes are unchanged — `summary` and `brief` —
 * because they key prompts a district may have rewritten.
 *
 * Unset means "detailed": the generate-minutes route's default when a caller
 * sent no length, and the one "One long version per item" describes.
 *
 * Only the one-version run reads this. A segmented run writes every length and
 * always sends "summary" for its motions, votes and single-pass fallback.
 *
 * Client-safe: the settings card renders the options from here and the route
 * resolves the stored value through the same parser.
 */

export const MINUTES_NARRATIVE_LENGTH_SETTING_KEY = "minutesNarrativeLength";

export const MINUTES_NARRATIVE_LENGTHS = ["detailed", "brief"] as const;

export type MinutesNarrativeLength = (typeof MINUTES_NARRATIVE_LENGTHS)[number];

const DEFAULT_MINUTES_NARRATIVE_LENGTH: MinutesNarrativeLength = "detailed";

export function isMinutesNarrativeLength(value: unknown): value is MinutesNarrativeLength {
  return typeof value === "string" && (MINUTES_NARRATIVE_LENGTHS as readonly string[]).includes(value);
}

/** Anything unset or unrecognised reads as the default. */
export function parseMinutesNarrativeLength(value: string | null | undefined): MinutesNarrativeLength {
  return isMinutesNarrativeLength(value) ? value : DEFAULT_MINUTES_NARRATIVE_LENGTH;
}

/** The pipeline's `detailLevel` for a stored length. */
export function detailLevelForLength(length: MinutesNarrativeLength): "summary" | "brief" {
  return length === "brief" ? "brief" : "summary";
}

export const MINUTES_NARRATIVE_LENGTH_OPTIONS: {
  value: MinutesNarrativeLength;
  label: string;
  description: string;
}[] = [
  {
    value: "detailed",
    label: "Detailed",
    description: "A full paragraph for each agenda item, longer the longer it was discussed.",
  },
  {
    value: "brief",
    label: "Brief",
    description: "At most three sentences per item, however long the discussion ran.",
  },
];
