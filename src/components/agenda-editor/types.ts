import type { ItemStatus } from "@/lib/types";

export interface AgendaEditorAttachment {
  fileName: string;
  isPrivate: boolean;
}

export interface AgendaEditorItem {
  id: string;
  title: string;
  isPrivate: boolean;
  status?: ItemStatus;
  attachments?: AgendaEditorAttachment[];
  /**
   * Optional because not every caller's item shape carries it (e.g. the
   * template builder has no notion of an owning user) — present on every
   * real agenda item, and read by the in-editor "move to another section"
   * permission check, which mirrors the item-editor page's ownership gate.
   */
  createdBy?: string | null;
}

export interface AgendaEditorSection {
  id: string;
  title: string;
  description?: string | null;
  motion?: string | null;
  motionIsReady: boolean;
  descriptionIsPrivate: boolean;
  descriptionIsReady: boolean;
  sortOrder: number;
  isPrivate: boolean;
  motionSortOrder: number;
  items: AgendaEditorItem[];
}

export interface AgendaEditorFeatures {
  attachments: boolean;
  itemStatus: boolean;
  privateToggle: boolean;
  /**
   * Ready/Draft review toggles on section description and motion.
   *
   * Optional and defaults to true so existing callers are unaffected. Distinct
   * from `canMarkReady`, which is a permission ("may this user promote?") and
   * is legitimately false for someone who should still SEE the state. This
   * asks whether the product has a review workflow at all. Every plan does
   * today; the seam stays for a caller that renders without one.
   */
  reviewStatus?: boolean;
}

/**
 * A prose editor for the section text modals.
 *
 * Injectable because the stored format was not always universal — a plan that
 * kept section text as Markdown in a hand-editable file would have been
 * corrupted by TipTap's HTML. Every plan stores HTML today, so the default
 * TipTap editor is what every caller gets; the seam stays because the
 * injection point costs nothing and the assumption might not hold forever.
 */
export type AgendaTextEditorRenderer = (props: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  minHeight?: string;
}) => import("react").ReactNode;
