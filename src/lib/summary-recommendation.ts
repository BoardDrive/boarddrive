import type { RecommendedActionType } from "@/lib/types";

/**
 * More than this many words in the Private note or the public description counts
 * as material to summarize. Someone may type a long note instead of uploading a
 * memo, and an item whose only content is that note is still worth a summary.
 */
export const SUMMARY_MIN_WORDS = 20;

/** Words in a TipTap HTML value (or plain text), after the markup is gone. */
export function countWords(value: string | null | undefined): number {
  if (!value) return 0;
  const text = value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .trim();
  return text ? text.split(/\s+/).length : 0;
}

export interface SummaryRecommendationInput {
  attachmentCount: number;
  recommendedActionType: RecommendedActionType;
  /** Words in the public description. Absent counts as none. */
  descriptionWords?: number;
  /** Words in the Private note (`aiSummary`). Absent counts as none. */
  privateNoteWords?: number;
}

/**
 * Whether an item has enough to draw a summary from: an attachment, or a
 * Private note or public description longer than SUMMARY_MIN_WORDS. A roll call
 * never is — it carries motion text and, now and then, an attachment, but there
 * is nothing in it to summarize. (A motion with nothing else behind it is not
 * enough either: public comment carries motion text too.)
 */
export function recommendForSummary(item: SummaryRecommendationInput): boolean {
  if (item.recommendedActionType === "ROLL_CALL") return false;
  return (
    item.attachmentCount > 0 ||
    (item.privateNoteWords ?? 0) > SUMMARY_MIN_WORDS ||
    (item.descriptionWords ?? 0) > SUMMARY_MIN_WORDS
  );
}

/** One short line saying why an item is, or is not, recommended. */
export function recommendationReason(item: SummaryRecommendationInput): string {
  if (item.recommendedActionType === "ROLL_CALL") return "Roll call";
  const parts: string[] = [];
  if (item.attachmentCount > 0) {
    parts.push(`${item.attachmentCount} ${item.attachmentCount === 1 ? "attachment" : "attachments"}`);
  }
  const note = item.privateNoteWords ?? 0;
  if (note > SUMMARY_MIN_WORDS) parts.push(`Private note, ${note} words`);
  const description = item.descriptionWords ?? 0;
  if (description > SUMMARY_MIN_WORDS) parts.push(`Description, ${description} words`);
  return parts.length > 0 ? parts.join(" · ") : "Nothing to draw on";
}
