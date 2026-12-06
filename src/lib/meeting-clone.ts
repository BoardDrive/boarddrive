/**
 * The rows a cloned meeting is built from. Pure, so the privacy rule is
 * testable without a database: a clone is a new DRAFT of the same agenda, and
 * everything that kept something off the public agenda in the source must keep
 * it off in the copy. Both privacy flags on a section, and the flag on an item,
 * travel with it — the columns default to false, so leaving one out silently
 * publishes what the source held back.
 */
import type { agendaItems, sections } from "@/lib/db/schema";

interface SourceSection {
  title: string;
  description: string | null;
  motion: string | null;
  sortOrder: number;
  isPrivate: boolean;
  descriptionIsPrivate: boolean;
}

interface SourceItem {
  title: string;
  description: string | null;
  recommendedAction: string | null;
  sortOrder: number;
  isPrivate: boolean;
}

interface SourceAttachment {
  fileName: string;
  description: string | null;
  mimeType: string;
  isPrivate: boolean;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function cloneSectionValues(meetingId: string, s: SourceSection): typeof sections.$inferInsert {
  return {
    meetingId,
    title: s.title,
    description: s.description ?? "",
    motion: s.motion ?? "",
    sortOrder: s.sortOrder,
    isPrivate: s.isPrivate,
    descriptionIsPrivate: s.descriptionIsPrivate,
  };
}

/** The "Prior attachments" list appended to a cloned item's description. Names and notes are escaped: they are free text. */
function priorAttachmentsBlock(attachments: SourceAttachment[]): string {
  const items = attachments.map((a) => {
    const desc = (a.description || "").trim();
    const name = a.mimeType === "text/html" ? "(link)" : a.fileName;
    return `<li>${escapeHtml(name)}${desc ? ` — ${escapeHtml(desc)}` : ""}</li>`;
  });
  return `<p>===== Prior attachments:</p><ul>${items.join("")}</ul>`;
}

export function cloneItemValues(
  sectionId: string,
  item: SourceItem,
  attachments: SourceAttachment[],
  createdBy: string
): typeof agendaItems.$inferInsert {
  const visible = attachments.filter((a) => !a.isPrivate);
  let description = item.description ?? "";
  if (visible.length > 0) {
    const block = priorAttachmentsBlock(visible);
    description = description.trim().length > 0 ? `${description}${block}` : block;
  }
  return {
    sectionId,
    title: item.title,
    description,
    recommendedAction: item.recommendedAction ?? "",
    sortOrder: item.sortOrder,
    status: "READY_TO_PUBLISH",
    isPrivate: item.isPrivate,
    createdBy,
  };
}
