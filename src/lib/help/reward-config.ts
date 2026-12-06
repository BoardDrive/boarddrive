/**
 * Help-video gift card — the rules, kept pure so they can be tested and shared
 * by the client (progress bar) and the server (src/lib/help/rewards.ts).
 *
 * A district SUPERUSER that district has named as a participant earns a card
 * every time they finish another `threshold` help videos they had not watched
 * before. Each video counts once per person, ever, so the number of cards on
 * offer is bounded by the guide videos that exist (help/videos.json).
 *
 * Two caps exist because recipients are public employees and the platform is
 * a vendor to their district: gift-ban rules (e.g. Illinois' $100-per-source-
 * per-year exception) are cumulative per person, so a per-card cap alone would
 * let repeating cards cross the line. The yearly cap is counted by email,
 * across districts.
 */

export const HELP_VIDEO_REWARD_STATUSES = [
  "ELIGIBLE",
  "SENT",
  "FAILED",
  "DECLINED",
  "HELD_CAP",
] as const;
export type HelpVideoRewardStatus = (typeof HELP_VIDEO_REWARD_STATUSES)[number];

/** Statuses that count against a person's yearly cap and a district's slots. */
export const LIVE_REWARD_STATUSES: readonly HelpVideoRewardStatus[] = [
  "ELIGIBLE",
  "SENT",
  "FAILED",
  "HELD_CAP",
];

/** Platform settings (control DB). */
export const REWARD_SETTING_KEYS = {
  enabled: "helpVideoRewardEnabled",
  amountCents: "helpVideoRewardAmountCents",
  threshold: "helpVideoRewardThreshold",
  maxPerDistrict: "helpVideoRewardMaxPerDistrict",
  annualCapCents: "helpVideoRewardAnnualCapCents",
} as const;

/**
 * Tenant setting: a JSON array of user ids. Written only by
 * /api/admin/help-rewards/participants, which validates it — deliberately not
 * in TENANT_WRITABLE_SETTING_KEYS.
 */
export const REWARD_PARTICIPANTS_SETTING_KEY = "helpVideoRewardParticipants";

/** Never more than this per card, or per person per year, whatever is saved. */
export const MAX_REWARD_CENTS = 9900;

const REWARD_DEFAULTS = {
  amountCents: 2500,
  threshold: 15,
  maxPerDistrict: 2,
  annualCapCents: MAX_REWARD_CENTS,
} as const;

/** A "watched" claim must arrive at least this share of the video's length after it started. */
const MIN_WATCH_FRACTION = 0.8;

export interface RewardConfig {
  enabled: boolean;
  amountCents: number;
  threshold: number;
  maxPerDistrict: number;
  annualCapCents: number;
}

function intIn(raw: string | null | undefined, min: number, max: number, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  return Math.min(max, Math.max(min, n));
}

/**
 * Turn stored platform settings into the rules. Out-of-range values are
 * clamped rather than trusted — the platform settings PUT stores whatever it
 * is sent, so this is where the $99 ceiling actually holds.
 */
export function parseRewardConfig(
  raw: Record<string, string | null | undefined>,
  videoCount: number
): RewardConfig {
  return {
    enabled: raw[REWARD_SETTING_KEYS.enabled] === "true",
    amountCents: intIn(raw[REWARD_SETTING_KEYS.amountCents], 100, MAX_REWARD_CENTS, REWARD_DEFAULTS.amountCents),
    threshold: intIn(
      raw[REWARD_SETTING_KEYS.threshold],
      1,
      Math.max(1, videoCount),
      Math.min(REWARD_DEFAULTS.threshold, Math.max(1, videoCount))
    ),
    maxPerDistrict: intIn(raw[REWARD_SETTING_KEYS.maxPerDistrict], 1, 50, REWARD_DEFAULTS.maxPerDistrict),
    annualCapCents: intIn(
      raw[REWARD_SETTING_KEYS.annualCapCents],
      100,
      MAX_REWARD_CENTS,
      REWARD_DEFAULTS.annualCapCents
    ),
  };
}

/** Validation for the platform settings PUT; null when the value is acceptable. */
export function rewardSettingError(key: string, value: string): string | null {
  const v = value.trim();
  if (key === REWARD_SETTING_KEYS.enabled) {
    return v === "" || v === "true" || v === "false" ? null : "must be true or false";
  }
  const bounds: Record<string, [number, number]> = {
    [REWARD_SETTING_KEYS.amountCents]: [100, MAX_REWARD_CENTS],
    [REWARD_SETTING_KEYS.annualCapCents]: [100, MAX_REWARD_CENTS],
    [REWARD_SETTING_KEYS.threshold]: [1, 1000],
    [REWARD_SETTING_KEYS.maxPerDistrict]: [1, 50],
  };
  const b = bounds[key];
  if (!b || v === "") return null;
  if (!/^\d+$/.test(v)) return "must be a whole number";
  const n = Number(v);
  return n < b[0] || n > b[1] ? `must be between ${b[0]} and ${b[1]}` : null;
}

/** Parse the stored participants list; anything malformed reads as nobody. */
export function parseParticipants(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Midnight UTC on Jan 1 of `now`'s year — the yearly cap and slot window. */
export function yearStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
}

/**
 * Whether a completion claim came late enough after the start. Server clock on
 * both ends; the client's own timing is never trusted.
 */
export function watchedLongEnough(startedAt: Date, now: Date, videoSeconds: number): boolean {
  return now.getTime() - startedAt.getTime() >= videoSeconds * MIN_WATCH_FRACTION * 1000;
}

/** Whether a card would put this person over the yearly cap. */
export function overYearlyCap(alreadyThisYearCents: number, amountCents: number, capCents: number): boolean {
  return alreadyThisYearCents + amountCents > capCents;
}

/** What the progress view shows. */
export interface HelpVideoProgress {
  watchedKeys: string[];
  totalVideos: number;
  /** Shown only to participants while the program is on. */
  reward: null | {
    threshold: number;
    towardNext: number;
    /** Unwatched videos left — fewer than needed means no further card for now. */
    remainingUnwatched: number;
    amountCents: number;
    cards: { amountCents: number; status: HelpVideoRewardStatus; createdAt: string }[];
  };
}
