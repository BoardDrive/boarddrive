/**
 * Who gets the Review preview — the district's answer to "who sees a meeting
 * while it is in REVIEW".
 *
 * REVIEW is the optional step between DRAFT and PUBLISHED: the agenda is
 * finished but not yet public notice, and somebody on the board looks at it
 * first. Which somebody was hardcoded to the BOARD_PRESIDENT role, and
 * districts differ — some want the president alone, some want the whole board
 * reading the packet ahead of the meeting. That is a district's call, not the
 * product's, so it is a setting.
 *
 * Two values, and no third. "Board president only" and "the whole board" are
 * the two real workflows; a per-member list would be a fourth role, not a
 * setting. BOARD_PRESIDENT is in the audience under both values — the setting
 * only ever answers whether BOARD_MEMBER joins them.
 *
 * The default is PRESIDENT, which is what every district got before this
 * existed, and it is also the narrower of the two — so an unset row, an
 * unparseable one, or a settings read that cannot resolve a tenant all land on
 * the same safe answer (see `parseReviewPreviewAudience`).
 *
 * This module is client-safe: the settings UI renders `REVIEW_PREVIEW_OPTIONS`
 * from it and the server resolves the stored value through
 * `getReviewPreviewAudience()` in `src/lib/db/queries.ts`. Both read the same
 * parser, so the picker cannot claim a state the gate would refuse.
 */
import type { Role } from "./types";

/** Tenant settings key holding the choice. */
export const REVIEW_PREVIEW_SETTING_KEY = "reviewPreviewAudience";

export const REVIEW_PREVIEW_AUDIENCES = ["PRESIDENT", "BOARD"] as const;

export type ReviewPreviewAudience = (typeof REVIEW_PREVIEW_AUDIENCES)[number];

/**
 * What an unset (or unreadable) setting means: the board president alone, the
 * behaviour every district had before the setting existed and the narrower of
 * the two answers.
 */
export const DEFAULT_REVIEW_PREVIEW_AUDIENCE: ReviewPreviewAudience = "PRESIDENT";

/** Options for the picker in Settings → Meeting Tools. */
export const REVIEW_PREVIEW_OPTIONS: {
  value: ReviewPreviewAudience;
  label: string;
  description: string;
}[] = [
  {
    value: "PRESIDENT",
    label: "Board President only",
    description:
      "Only members with the Board President role see a meeting in Review. Everyone else on the board waits for it to be published.",
  },
  {
    value: "BOARD",
    label: "All board members",
    description:
      "Every Board Member and Board President sees a meeting in Review, giving the whole board an early look before it becomes public notice.",
  },
];

/**
 * Coerce a stored settings value to an audience. Anything unrecognised —
 * unset, empty, a value written by a newer build — reads as the default, which
 * is the narrower audience. A visibility setting must not widen on a value it
 * does not understand.
 */
export function parseReviewPreviewAudience(
  value: string | null | undefined
): ReviewPreviewAudience {
  return (REVIEW_PREVIEW_AUDIENCES as readonly string[]).includes(value ?? "")
    ? (value as ReviewPreviewAudience)
    : DEFAULT_REVIEW_PREVIEW_AUDIENCE;
}

/**
 * Is this board role inside the district's Review preview audience?
 *
 * Answers for the BOARD roles ONLY, and returns false for everyone else —
 * including the administrators who can plainly see a Review meeting. It is not
 * the whole "may this user see this meeting" question; it is the one axis this
 * setting moves, so callers keep their existing role logic around it (see
 * `meetingVisibleInList` and `getDashboardMeetings` in db/queries.ts).
 */
export function canPreviewReviewMeeting(
  role: Role | null | undefined,
  audience: ReviewPreviewAudience
): boolean {
  if (role === "BOARD_PRESIDENT") return true;
  if (role === "BOARD_MEMBER") return audience === "BOARD";
  return false;
}
