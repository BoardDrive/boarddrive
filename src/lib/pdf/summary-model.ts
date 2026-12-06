/**
 * Shaping a meeting into the Board Summary PDF's sections, for the copy
 * attached to the Notify Board email.
 *
 * GET /api/meetings/[id]/summary-pdf builds the same thing inline for whoever
 * is asking. Here the reader is every board member at once, so this takes the
 * board's view (private sections and items included) and, for the "open"
 * version, removes closed session. Unlike the agenda, a closed-session
 * section or item is dropped outright rather than kept as a title: the summary
 * is a list of summaries, and a title with no summary under it says nothing.
 *
 * Pure and free of `@/ee`: the caller hands the result to `generateSummaryPdf`.
 * Its output is structurally `SummarySectionData[]`.
 */
import { splitItemTitle } from "./toc-generator";

interface SummaryModelInput {
  sections: Array<{
    title: string;
    isPrivate: boolean | null;
    items: Array<{
      title: string;
      isPrivate: boolean | null;
      itemSummary?: string | null;
    }>;
  }>;
}

interface SummaryModelSection {
  title: string;
  isPrivate: boolean;
  items: { title: string; summary: string; letter: string }[];
}

export function buildSummarySections(
  meeting: SummaryModelInput,
  version: "full" | "open"
): SummaryModelSection[] {
  const open = version === "open";
  return meeting.sections
    .filter((s) => !(open && s.isPrivate))
    .map((s) => ({
      title: s.title,
      isPrivate: s.isPrivate ?? false,
      items: s.items
        // itemSummary, not aiSummary: the AI-written board summary, never the
        // staff member's hand-typed Private note.
        .filter((i) => i.itemSummary && !(open && i.isPrivate))
        .map((i) => {
          const { letter, body } = splitItemTitle(i.title);
          return { title: body, summary: i.itemSummary!, letter };
        }),
    }))
    .filter((s) => s.items.length > 0);
}
