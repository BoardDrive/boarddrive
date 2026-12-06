import type { ToolsVisibilityConfig } from "@/lib/tools-config";

/** The subset of tenant tool toggles the edit-page menus actually read. */
export type MeetingToolFlags = Pick<
  ToolsVisibilityConfig,
  | "aiItemSummaryEnabled"
  | "aiMeetingFeedbackEnabled"
  | "aiPodcastEnabled"
  | "aiPhoneBriefingEnabled"
  | "showMoveToReview"
  | "showGenerateNarrative"
  | "showMotionTracking"
  | "showSummary"
  | "aiConsentActionEnabled"
>;

/** Every action the Tools menu can render. Ids match the menu's own rows. */
export type ToolId =
  | "summary-maker"
  | "podcast-maker"
  | "review-call"
  | "board-signins"
  | "notify-board"
  | "notify-public"
  | "capture"
  | "edit-minutes"
  | "finalize-minutes"
  | "motion-pdf"
  | "upload-minutes";

/**
 * One segment of the status pill in the Tools menu. A null action means the
 * transition is unreachable from the meeting's current status.
 */
export interface StatusOption {
  key: "DRAFT" | "REVIEW" | "PUBLISHED";
  label: string;
  color: string;
  action: (() => void) | null;
}

/** Row styling shared by every menu button across both edit-page menus. The
 *  taller mobile row is for the bottom drawer these menus become below `md`,
 *  where a 1.5-unit row is a thumb-sized miss. */
export const MENU_ITEM_CLASS =
  "w-full text-left px-2 py-2.5 md:py-1.5 rounded-md transition-colors flex items-center justify-between gap-2 text-sm text-foreground enabled:hover:bg-primary-100 enabled:hover:text-primary-900 disabled:opacity-60 disabled:cursor-not-allowed";

/** Same row, but for always-enabled actions (no disabled state to style). */
export const MENU_ITEM_PLAIN_CLASS =
  "w-full text-left px-2 py-2.5 md:py-1.5 rounded-md transition-colors flex items-center gap-2 text-sm text-foreground hover:bg-primary-100 hover:text-primary-900";

export const MENU_COLUMN_LABEL_CLASS =
  "font-bold uppercase tracking-widest mb-3 whitespace-nowrap text-[0.6875rem] text-muted-foreground";

export const MENU_SECTION_LABEL_CLASS =
  "px-2 pb-1 text-[0.6875rem] font-bold tracking-[0.06em] uppercase text-muted-foreground";
