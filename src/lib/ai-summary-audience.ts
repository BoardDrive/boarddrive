/**
 * What an item summary may read, by who will read what it writes.
 *
 * Generate Summary has one prompt and three destinations, and the destination
 * decides the audience (see the privacy table in CLAUDE.md):
 *
 *   description  PUBLIC. It is published with the agenda. The Private note and
 *                private attachments are board-only, so neither may be in the
 *                prompt — a model that has read them can restate them, and
 *                redaction of names does not make a closed-session matter public.
 *   itemSummary  Board. Reads the Private note (as labelled background) and the
 *                board-visible attachments.
 *   aiSummary    This IS the Private note: it must not read its own previous
 *                value as background.
 */
export type SummaryTarget = "description" | "aiSummary" | "itemSummary";

interface WithPrivateFlag {
  isPrivate: boolean;
}

export function summaryInputsFor<A extends WithPrivateFlag>(
  target: SummaryTarget,
  item: { aiSummary: string | null; attachments: A[] }
): { privateNote: string | null; attachments: A[] } {
  if (target === "description") {
    return { privateNote: null, attachments: item.attachments.filter((a) => !a.isPrivate) };
  }
  if (target === "aiSummary") {
    return { privateNote: null, attachments: item.attachments };
  }
  return { privateNote: item.aiSummary, attachments: item.attachments };
}
