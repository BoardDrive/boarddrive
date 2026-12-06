/**
 * Pure pieces of "Re-check this item": which of a one-item run's findings are
 * trustworthy, and how they replace that item's old ones in the stored review.
 */

import type { FeedbackFinding, MeetingFeedback } from "./feedback-shared";

/**
 * Categories that need the whole agenda to judge. A one-item run cannot see the
 * other items, so anything it says about these is a guess.
 */
const NEEDS_WHOLE_AGENDA: ReadonlySet<string> = new Set(["duplication", "follow_up"]);

/** A one-item run's findings that really are about that item, ids made unique. */
export function itemFindingsFromRecheck(
  findings: FeedbackFinding[],
  itemId: string,
  stamp: string
): FeedbackFinding[] {
  return findings
    .filter((f) => f.scope.itemId === itemId && !NEEDS_WHOLE_AGENDA.has(f.category))
    .map((f) => ({ ...f, id: `rc${stamp}-${f.id}` }));
}

interface AckLike {
  key: string;
  resolution?: "fixed" | "ignored";
}

/**
 * The stored review after re-checking one item: that item's findings are
 * replaced, nothing else moves (summary, other items, section and meeting
 * findings, the review's own timestamp).
 *
 * "Fixed" marks on the item are dropped. A fixed mark only holds until a later
 * review of the item, and this is one: if the same finding comes back the fix
 * did not take and it must show as active; if not, it is simply gone. Ignored
 * marks are permanent by design and are kept. Ack keys start with the item id.
 */
export function mergeItemRecheck<A extends AckLike>(
  existing: MeetingFeedback,
  itemId: string,
  fresh: FeedbackFinding[],
  acks: A[]
): { content: MeetingFeedback; acks: A[] } {
  return {
    content: {
      summary: existing.summary,
      findings: [
        ...existing.findings.filter((f) => f.scope.itemId !== itemId),
        ...fresh,
      ],
    },
    acks: acks.filter((a) => !(a.key.startsWith(`${itemId}:`) && a.resolution === "fixed")),
  };
}
