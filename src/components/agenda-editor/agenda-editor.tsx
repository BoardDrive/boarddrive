"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import dynamic from "next/dynamic";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  DndContext,
  closestCenter,
  useDroppable,
  type DragStartEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import {
  GripVertical,
  Lock,
  ArrowRightLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { ItemStatus } from "@/lib/types";
import { SectionExpandIcon, useSectionPanelTransition } from "./section-expand";
import { splitTitle, badgeLabel } from "@/lib/agenda-titles";
import type {
  AgendaEditorFeatures,
  AgendaEditorItem,
  AgendaEditorSection,
  AgendaTextEditorRenderer,
} from "./types";
import { editSize } from "./edit-type";
import {
  AttachmentCountPill,
  ITEM_ROW_ATTACHMENT_SLOT_W,
  ItemPrivacyPill,
  ItemPrivacyToggle,
  ItemRowTrashButton,
  ItemStatusLabel,
  ItemStatusToggle,
} from "./row-controls";

// Only mounted while a section description / recommended action is being
// edited. Lazy because it owns this file's entire TipTap dependency.
const SectionTextEditModal = dynamic(() => import("./section-text-edit-modal"), { ssr: false });

export {
  splitTitle,
  badgeLabel,
  toAlpha,
  renumberTitles,
} from "@/lib/agenda-titles";

export type {
  AgendaEditorFeatures,
  AgendaEditorItem,
  AgendaEditorSection,
} from "./types";

/**
 * Why a control is dead on a posted agenda. The API refuses these edits
 * (`publish-freeze.ts`); the editor stops offering them so the refusal is
 * never how someone finds out.
 */
const NOTICE_LOCKED_HINT =
  "Locked: the agenda is published. Unpublish it to change the agenda itself.";

export const statusConfig: Record<ItemStatus, { label: string; bg: string; color: string; dot: string; border: string }> = {
  DRAFT: { label: "Draft", bg: "#f3f4f6", color: "#4b5563", dot: "#6b7280", border: "#d1d5db" },
  READY_TO_PUBLISH: { label: "Ready", bg: "#ecfdf5", color: "#047857", dot: "#059669", border: "#86efac" },
};

/**
 * The cluster of controls (draft/ready, public/private, delete) that sits after
 * a section or item title. Shared by both rows so they stay in step.
 */
const ROW_CONTROLS_CLASS =
  "flex flex-nowrap items-center gap-1.5 md:gap-2 shrink-0 ml-auto md:ml-0";

/**
 * Added to that cluster only when it has something to show below `md`, where
 * the row turns into a column and the controls drop onto a line of their own.
 * Without a rule they read as loose buttons floating under the heading rather
 * than as that heading's controls. From `md` up the cluster sits inline after
 * the title, where the same rule would cut the row in half — hence `max-md:`
 * on every part of it, and hence the caller checking there is a control to
 * separate before applying it, so an empty cluster never draws a stray line.
 */
const ROW_CONTROLS_DIVIDER_CLASS =
  "max-md:mt-0.5 max-md:w-full max-md:justify-end max-md:border-t max-md:border-border-light max-md:pt-2";

export function AddSectionDivider({ onClick, dataTour }: { onClick: () => void; dataTour?: string }) {
  return (
    <div className="w-full flex items-center gap-3 py-3" {...(dataTour ? { "data-tour": dataTour } : {})}>
      <div className="flex-1 h-px bg-border" />
      <button
        onClick={onClick}
        className="font-semibold tracking-tight transition-all hover:scale-105 active:scale-95 text-muted-foreground"
        style={{
          fontFamily: "var(--font-display)",
          fontSize: editSize("addDivider"),
        }}
        title="Add section here"
      >
        +
      </button>
      <div className="flex-1 h-px bg-border" />
    </div>
  );
}

interface SortableItemProps {
  item: AgendaEditorItem;
  canEdit: boolean;
  // The meeting is published or archived: title, order and privacy are public
  // notice, so reordering, privacy and deletion are off the table.
  noticeLocked?: boolean;
  canMarkReady: boolean;
  features: AgendaEditorFeatures;
  // When the parent section is private, items inside cannot be toggled
  // to public — the toggle renders as a locked "Private" indicator.
  sectionIsPrivate?: boolean;
  editHref?: string;
  // Pre-bound to this item's id by the caller — see onWarmItemEdit on
  // SortableSectionProps.
  onWarmItem?: () => void;
  onSelect?: () => void;
  onToggleStatus?: (status: ItemStatus) => void;
  onTogglePrivate: () => void;
  onRemove: () => void;
  dataTour?: string;
}

export function SortableItem({
  item,
  canEdit,
  noticeLocked = false,
  canMarkReady,
  features,
  sectionIsPrivate,
  editHref,
  onWarmItem,
  onSelect,
  onToggleStatus,
  onTogglePrivate,
  onRemove,
  dataTour,
}: SortableItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id: item.id, disabled: noticeLocked });
  const router = useRouter();
  const [, setHovered] = useState(false);
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const cfg = item.status ? statusConfig[item.status] : statusConfig.DRAFT;

  const titleClass =
    "flex-1 min-w-0 truncate font-normal transition-opacity hover:opacity-70 text-foreground";
  const titleStyle = { fontSize: editSize("itemTitle") } as const;
  const titleNode = editHref ? (
    <Link
      href={editHref}
      className={titleClass}
      style={titleStyle}
      title={item.title}
      // Warm the item editor's route payload and /edit-data JSON so the click
      // swaps without a skeleton.
      onMouseEnter={() => { router.prefetch(editHref); onWarmItem?.(); }}
      onPointerDown={onWarmItem}
      onFocus={() => { router.prefetch(editHref); onWarmItem?.(); }}
    >
      {item.title}
    </Link>
  ) : onSelect ? (
    <button
      type="button"
      onClick={onSelect}
      className={`${titleClass} text-left bg-transparent border-none outline-none cursor-pointer`}
      style={titleStyle}
      title={item.title || "Untitled item"}
    >
      {item.title || <span style={{ fontStyle: "italic", opacity: 0.6 }}>Untitled item</span>}
    </button>
  ) : (
    <span className={titleClass} style={titleStyle} title={item.title}>{item.title}</span>
  );

  const publicAttachments = (item.attachments ?? []).filter((a) => !a.isPrivate).length;
  const privateAttachments = (item.attachments ?? []).filter((a) => a.isPrivate).length;

  return (
    <div
      ref={setNodeRef}
      style={{
        ...style,
        fontSize: editSize("itemTitle"),
        backgroundColor: "hsl(var(--shad-muted))",
      }}
      className="flex items-center gap-1.5 px-2 md:gap-2.5 md:px-4 rounded-lg py-3"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...(dataTour ? { "data-tour": dataTour } : {})}
    >
      {/* Drag handle — centred against the whole row, which is two lines below
          `md` now that the controls sit on their own. Top-aligning it there
          left the grip floating up beside the title. */}
      {canEdit && !noticeLocked && (
        <div className="shrink-0">
          <button
            {...attributes}
            {...listeners}
            className="cursor-grab active:cursor-grabbing p-2 md:p-0.5 rounded text-text-light"
            title="Drag to reorder"
          >
            <GripVertical className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Content: title row, then controls row on mobile; flat horizontal on md+ */}
      <div className="flex-1 min-w-0 flex flex-col gap-1.5 md:flex-row md:items-center md:gap-4">
        {titleNode}
        {/* Controls — pills + draft/ready toggle + private toggle + delete.
            The attachment pills are desktop-only, so they don't count toward
            whether this cluster earns its mobile rule. */}
        <div
          className={`${ROW_CONTROLS_CLASS} ${
            features.itemStatus || (canEdit && (features.privateToggle || !noticeLocked))
              ? ROW_CONTROLS_DIVIDER_CLASS
              : ""
          }`}
        >
        {features.attachments && (
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <div className={`${ITEM_ROW_ATTACHMENT_SLOT_W} flex justify-center`} style={{ width: 68, minWidth: 68, maxWidth: 68 }}>
              {publicAttachments > 0 ? (
                <AttachmentCountPill
                  count={publicAttachments}
                  isPrivate={false}
                  names={(item.attachments ?? []).filter((a) => !a.isPrivate).map((a) => a.fileName).join(", ")}
                  editHref={editHref}
                  onSelect={onSelect}
                  onWarm={onWarmItem}
                />
              ) : null}
            </div>
            <div className={`${ITEM_ROW_ATTACHMENT_SLOT_W} flex justify-center`} style={{ width: 68, minWidth: 68, maxWidth: 68 }}>
              {privateAttachments > 0 ? (
                <AttachmentCountPill
                  count={privateAttachments}
                  isPrivate
                  names={(item.attachments ?? []).filter((a) => a.isPrivate).map((a) => a.fileName).join(", ")}
                  editHref={editHref}
                  onSelect={onSelect}
                  onWarm={onWarmItem}
                />
              ) : null}
            </div>
          </div>
        )}
          {features.itemStatus && (canEdit ? (() => {
            const isReady = item.status === "READY_TO_PUBLISH";
            const promoteBlocked = !canMarkReady && !isReady;
            return (
              <ItemStatusToggle
                ready={isReady}
                disabled={promoteBlocked}
                onToggle={() => onToggleStatus?.(isReady ? "DRAFT" : "READY_TO_PUBLISH")}
                title={promoteBlocked ? "Only admins and superusers can mark items as ready" : undefined}
              />
            );
          })() : (
            <ItemStatusLabel label={cfg.label} background={cfg.dot} />
          ))}
          {canEdit && features.privateToggle && (() => {
            const lockedPrivate = !!sectionIsPrivate || noticeLocked;
            const lockReason = sectionIsPrivate
              ? "Locked: section is private, so items cannot be made public"
              : NOTICE_LOCKED_HINT;
            const showPrivate = !!sectionIsPrivate || item.isPrivate;
            return (
              <ItemPrivacyToggle
                isPrivate={showPrivate}
                onToggle={onTogglePrivate}
                locked={lockedPrivate}
                lockReason={lockReason}
                title={
                  lockedPrivate
                    ? lockReason
                    : item.isPrivate
                      ? "Make item content public"
                      : "Make item content private (title still shown)"
                }
                aria-label={showPrivate ? "Item is private" : "Item is public"}
              />
            );
          })()}
          {canEdit && !noticeLocked && (
            <ItemRowTrashButton onClick={onRemove} title="Remove item" />
          )}
        </div>
      </div>
    </div>
  );
}

// Strip HTML tags for a plain-text preview
function plainTextPreview(html: string | null | undefined, maxLen = 70): string {
  if (!html) return "";
  let text = html;
  text = text.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<br\s*\/?>/gi, " ");
  text = text.replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, " ");
  text = text.replace(/<[^>]+>/g, "");
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  text = text.replace(/\s+/g, " ").trim();
  return text.length > maxLen ? text.slice(0, maxLen) + "…" : text;
}

interface SectionTextTileProps {
  label: string;
  html: string;
  isAdmin: boolean;
  onEdit: () => void;
  onClear: () => void;
  /** Optional right-side control */
  rightControl?: ReactNode;
  tintColor?: "green" | "red" | "blue";
  /** Optional drag handle rendered as the first element */
  dragHandle?: ReactNode;
}

function SectionTextTile({ label, html, isAdmin, onEdit, onClear, rightControl, tintColor, dragHandle }: SectionTextTileProps) {
  const preview = plainTextPreview(html);
  const [confirming, setConfirming] = useState(false);
  const tileBg = tintColor === "green" ? "var(--success-bg, #f0fdf4)"
    : tintColor === "red" ? "var(--private-bg)"
    : tintColor === "blue" ? "var(--info-bg)"
    : "hsl(var(--shad-muted))";
  return (
    <div
      className="flex flex-col gap-2 md:flex-row md:items-center pl-3 pr-3 md:pr-4 py-2.5 rounded-lg transition-colors border border-border"
      style={{ background: tileBg }}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
      {dragHandle}
      <span
        className="shrink-0 font-bold uppercase tracking-wide text-text-light"
        style={{ fontSize: editSize("meta") }}
      >
        {label}:
      </span>
      {isAdmin ? (
        <button
          type="button"
          onClick={onEdit}
          className="flex-1 min-w-0 text-left truncate transition-opacity hover:opacity-70 active:opacity-50 text-foreground"
          style={{ fontSize: editSize("preview") }}
        >
          {preview || <span style={{ opacity: 0.4, fontStyle: "italic" }}>Click to edit…</span>}
        </button>
      ) : (
        <span
          className="flex-1 min-w-0 truncate text-foreground"
          style={{ fontSize: editSize("preview") }}
        >
          {preview}
        </span>
      )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 shrink-0 self-end md:self-auto">
      {rightControl}
      {isAdmin && (
        <ItemRowTrashButton onClick={() => setConfirming(true)} title={`Remove ${label.toLowerCase()}`} />
      )}
      </div>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle className="text-primary" style={{ fontFamily: "var(--font-display)", fontSize: "clamp(1.25rem, 5vw, 1.5rem)" }}>
              Delete {label}?
            </DialogTitle>
            <DialogDescription className="text-base">
              The {label.toLowerCase()} content will be permanently removed. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { onClear(); setConfirming(false); }}>
              Delete {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Replaces the dashed "+ Add Item / + Description / + Recommended Action"
 * row for as long as a real item from THIS section is being dragged — a
 * dnd-kit drop target, not a sortable tile, so it lives in `combinedIds`'
 * DndContext but not its SortableContext. Styled like the buttons it
 * replaces (dashed border, same height) but green, so it reads as a distinct
 * kind of drop target rather than another item slot.
 */
function MoveDropZone({ id }: { id: string }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className="flex h-auto w-full items-center justify-center gap-2 rounded-md border-2 border-dashed py-3 font-medium transition-colors"
      style={{
        fontSize: editSize("dropRow"),
        borderColor: "var(--success, #0a6c44)",
        background: isOver ? "var(--success-bg-strong, #b8f0d3)" : "var(--success-bg, #d1f5e4)",
        color: "var(--success, #0a6c44)",
      }}
    >
      <ArrowRightLeft className="w-4 h-4 shrink-0" strokeWidth={2} />
      Move to another section
    </div>
  );
}

interface SortableMotionTileProps {
  id: string;
  section: AgendaEditorSection;
  isAdmin: boolean;
  rightControl: ReactNode;
  onEdit: () => void;
  onClear: () => void;
}

function SortableMotionTile({ id, section, isAdmin, rightControl, onEdit, onClear }: SortableMotionTileProps) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  return (
    // Help's "Show me" for the consent-agenda topic rings this tile: the edit
    // modal it opens is where Generate motion lives, and a spotlight cannot
    // reach a control two clicks deep.
    <div ref={setNodeRef} style={style} data-tour="section-motion">
      <SectionTextTile
        label="Recommended Action"
        html={section.motion!}
        isAdmin={isAdmin}
        onEdit={onEdit}
        onClear={onClear}
        tintColor="blue"
        dragHandle={
          isAdmin ? (
            <div className="shrink-0">
              <button
                {...attributes}
                {...listeners}
                className="cursor-grab active:cursor-grabbing p-2 md:p-0.5 rounded text-text-light"
                title="Drag to reorder"
              >
                <GripVertical className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : undefined
        }
        rightControl={rightControl}
      />
    </div>
  );
}

interface SortableSectionProps {
  section: AgendaEditorSection;
  isAdmin: boolean;
  isAdminOrAbove: boolean;
  staffReadOnly: boolean;
  // Published or archived: the section's title, order, privacy and very
  // existence are public notice and stop being editable. Its description and
  // recommended action are supporting material and do not.
  noticeLocked?: boolean;
  reorderingMode: boolean;
  collapsed: boolean;
  features: AgendaEditorFeatures;
  canMarkReady: boolean;
  onToggleCollapse: () => void;
  onTogglePrivate: () => void;
  onRemove: () => void;
  onRename: (title: string) => void;
  onAddItem?: () => void;
  onRemoveItem: (itemId: string) => void;
  onToggleItemStatus?: (itemId: string, status: ItemStatus) => void;
  onToggleItemPrivate: (itemId: string) => void;
  onReorderItems: (activeId: string, overId: string) => void;
  onUpdateDescription: (description: string) => void;
  onUpdateMotion: (motion: string) => void;
  onUpdateMotionIsReady: (ready: boolean) => void;
  onUpdateMotionSortOrder?: (motionSortOrder: number) => void;
  onUpdateDescriptionIsReady: (ready: boolean) => void;
  onUpdateDescriptionIsPrivate: (isPrivate: boolean) => void;
  /**
   * Whether the meeting has another section an item could move to — with
   * only one section there is nowhere to drop it, so the tile never renders.
   */
  otherSectionsExist?: boolean;
  /**
   * Per-item permission check for the "move to another section" drop
   * target, evaluated on the item being dragged when its drag starts.
   * Mirrors the item-editor page's `canMove` (admin-or-above, or the
   * item's own owner while it's still a draft) — kept as a caller-supplied
   * predicate rather than baked in here, since only the caller has the
   * signed-in user's id to compare against `item.createdBy`. Omitted (as
   * for the read-only template builder) means the tile never shows, same as
   * omitting `onRequestMoveItem`.
   */
  canRequestMoveItem?: (item: AgendaEditorItem) => boolean;
  /**
   * Fired when the dragged item is dropped on the move tile, instead of
   * running the normal reorder logic — the caller owns the confirmation
   * modal and the actual section-move API call.
   */
  onRequestMoveItem?: (itemId: string) => void;
  getItemEditHref?: (item: AgendaEditorItem) => string | undefined;
  // Hover/focus prefetch for the item editor's route payload — see
  // useItemEditWarmup. Only meaningful alongside getItemEditHref.
  onWarmItemEdit?: (item: AgendaEditorItem) => void;
  onItemSelect?: (item: AgendaEditorItem) => void;
  tagFirstItem?: boolean;
  renderItemEditor?: (item: AgendaEditorItem) => ReactNode;
  editingItemId?: string;
  /** Whether to show the board-only motion field (admin only) */
  showMotion?: boolean;
  /** When provided, shows a Generate button in the motion modal */
  onGenerateMotion?: () => Promise<string | null>;
  /** Swap the prose editor used by the section text modals (see the type). */
  renderTextEditor?: AgendaTextEditorRenderer;
}

export function SortableSection({
  section,
  isAdmin,
  isAdminOrAbove,
  staffReadOnly,
  noticeLocked = false,
  reorderingMode,
  collapsed,
  features,
  canMarkReady,
  onToggleCollapse,
  onTogglePrivate,
  onRemove,
  onRename,
  onAddItem,
  onRemoveItem,
  onToggleItemStatus,
  onToggleItemPrivate,
  onReorderItems,
  onUpdateDescription,
  onUpdateMotion,
  onUpdateMotionIsReady,
  onUpdateMotionSortOrder,
  onUpdateDescriptionIsReady,
  onUpdateDescriptionIsPrivate,
  otherSectionsExist = false,
  canRequestMoveItem,
  onRequestMoveItem,
  getItemEditHref,
  onWarmItemEdit,
  onItemSelect,
  tagFirstItem,
  renderItemEditor,
  editingItemId,
  showMotion = true,
  onGenerateMotion,
  renderTextEditor,
}: SortableSectionProps) {
  const [editingMotion, setEditingMotion] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({
      id: section.id,
      disabled: !reorderingMode,
      // dnd-kit re-animates a sortable whenever its box moves. A section above
      // this one collapsing moves it, and that read as the tiles jumping
      // around before the close finished. Reordering never needs it: drops
      // are positioned by the drag transform.
      animateLayoutChanges: () => false,
    });
  const panelTransition = useSectionPanelTransition();
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const hasMotion = !!(section.motion && section.motion.trim());
  const hasDescription = !!(section.description && section.description.trim());

  const MOTION_ID = `__motion_${section.id}__`;
  const canShowMotion = isAdmin && showMotion && hasMotion;
  const motionPos = canShowMotion ? Math.min(section.motionSortOrder ?? 0, section.items.length) : section.items.length;
  const itemIds = section.items.map(i => i.id);
  const combinedIds: string[] = canShowMotion
    ? [...itemIds.slice(0, motionPos), MOTION_ID, ...itemIds.slice(motionPos)]
    : itemIds;

  const showReview = features.reviewStatus !== false;

  // Set for as long as a real item (never the MOTION_ID tile) from THIS
  // section's own drag is in flight and is eligible to move — drives the
  // dashed-row ↔ green-tile swap below. Reset on drag end/cancel regardless
  // of outcome, so a cancelled or reordering drag never leaves it stuck on.
  const moveZoneId = `__move_${section.id}__`;
  const [draggingMovableItemId, setDraggingMovableItemId] = useState<string | null>(null);
  const canShowMoveZone = otherSectionsExist && !!onRequestMoveItem;

  const handleItemDragStart = (event: DragStartEvent) => {
    const activeId = String(event.active.id);
    if (!canShowMoveZone || activeId === MOTION_ID) {
      setDraggingMovableItemId(null);
      return;
    }
    const draggedItem = section.items.find((i) => i.id === activeId);
    const eligible = !!draggedItem && (canRequestMoveItem ? canRequestMoveItem(draggedItem) : true);
    setDraggingMovableItemId(eligible ? activeId : null);
  };

  const motionRightControl = (
    <>
      {showReview && (
        <ItemStatusToggle
          ready={!!section.motionIsReady}
          onToggle={() => onUpdateMotionIsReady(!section.motionIsReady)}
          title={section.motionIsReady ? "Mark as draft" : "Mark recommended action as ready"}
        />
      )}
      {features.privateToggle && (
      <div
        className="relative shrink-0 flex items-center rounded-lg p-1 md:p-0"
        style={{ opacity: 0.75 }}
        title="Recommended actions are always private."
      >
        <span className="md:hidden">
          <Lock className="w-4 h-4" style={{ color: "var(--private)" }} />
        </span>
        <ItemPrivacyPill isPrivate />
      </div>
      )}
    </>
  );

  return (
    <div
      ref={setNodeRef}
      data-section-id={section.id}
      style={{
        ...style,
        background: section.isPrivate ? "#808080" : "hsl(var(--shad-card))",
        // Borderless by default: the header's own --surface-warm fill already
        // separates each tile from the page, so an outline on top of it mostly
        // read as extra weight. The dashed one stays — it is not decoration but
        // the only cue that drag-to-reorder is live.
        //
        // What holds the tile together now is background contrast alone. If the
        // page background ever moves closer to --shad-card, an expanded section
        // loses its edge entirely and this needs a real boundary again.
        border: reorderingMode
          ? "1px dashed hsl(var(--shad-primary))"
          : "none",
        overflowAnchor: "none",
      }}
      className="rounded-lg overflow-hidden shadow-md transition-[border,background,border-color] duration-500"
    >
      <div
        className="pl-3 pr-3 md:pl-5 md:pr-7 py-3.5 flex items-start md:items-center gap-3"
        {...(tagFirstItem ? { "data-tour": "edit-section-card" } : {})}
        style={{
          // No rule under an expanded header either. It was invisible in
          // practice — --border-light across the --surface-warm/--shad-card
          // boundary is swamped by the background change already happening
          // there — so it cost a 1px reflow to draw nothing.
          background: reorderingMode ? "hsl(var(--shad-muted))" : "var(--surface-warm)",
        }}
      >
        {/* Left icon: collapse toggle (desktop only — the number badge toggles
            collapse on mobile, where space is tight) or drag handle */}
        <div className={`shrink-0 pt-0.5 ${reorderingMode ? "" : "hidden md:block"}`}>
          {!reorderingMode && (
            <button
              type="button"
              onClick={onToggleCollapse}
              data-tour-click="edit-section-collapse"
              className="p-2 md:p-0.5 rounded-md transition-all active:scale-90 text-text-light"
              aria-label={collapsed ? "Expand section" : "Collapse section"}
              aria-expanded={!collapsed}
            >
              <SectionExpandIcon collapsed={collapsed} className="w-4 h-4" />
            </button>
          )}
          {isAdmin && reorderingMode && (
            <button
              {...attributes}
              {...listeners}
              className="cursor-grab active:cursor-grabbing p-2 md:p-0.5 rounded-md transition-colors text-text-light"
              title="Drag to reorder"
            >
              <GripVertical className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Content: title row + controls below on mobile, side-by-side on md+ */}
        <div className="flex-1 min-w-0 flex flex-col md:flex-row md:items-center md:justify-between gap-y-1.5">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            {splitTitle(section.title).prefix && (
              <button
                type="button"
                onClick={onToggleCollapse}
                disabled={reorderingMode}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary font-medium leading-[0] text-primary-foreground transition-all active:scale-90 disabled:cursor-default disabled:active:scale-100"
                style={{
                  fontSize: editSize("sectionBadge"),
                  minWidth: "2rem",
                  cursor: reorderingMode ? "default" : "pointer",
                }}
                title={collapsed ? "Expand section" : "Collapse section"}
                aria-label={collapsed ? "Expand section" : "Collapse section"}
                aria-expanded={!collapsed}
              >
                {/* leading-[0] on the button kills the flex line-strut that
                    sits digits high; the nudge offsets mono "1"/"I" ink that
                    reads left of true center. */}
                <span className="leading-none translate-x-[0.5px]">
                  {badgeLabel(splitTitle(section.title).prefix)}
                </span>
              </button>
            )}
            {/* Below md a collapsed tile shows its title as plain text that
                wraps to two lines (the rename box is one line and can't), and
                tapping it opens the section. Renaming happens once it's open. */}
            {collapsed && !reorderingMode && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="md:hidden min-w-0 flex-1 text-left font-medium text-text-secondary line-clamp-2 break-words"
                style={{ fontSize: editSize("sectionTitle"), lineHeight: 1.3 }}
                aria-expanded={false}
              >
                {splitTitle(section.title).name}
              </button>
            )}
            {isAdmin && !reorderingMode && !noticeLocked ? (
              <input
                type="text"
                defaultValue={splitTitle(section.title).name}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  const { prefix } = splitTitle(section.title);
                  const newTitle = prefix ? `${prefix}. ${val}` : val;
                  if (val && newTitle !== section.title) onRename(newTitle);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                className={`flex-1 min-w-0 border-none bg-transparent font-medium text-text-secondary outline-none focus:ring-0 ${
                  collapsed ? "max-md:hidden" : ""
                }`}
                style={{ padding: 0, fontSize: editSize("sectionTitle") }}
              />
            ) : (
              <span
                className={`min-w-0 truncate font-medium text-text-secondary ${
                  collapsed && !reorderingMode ? "max-md:hidden" : ""
                }`}
                style={{ fontSize: editSize("sectionTitle") }}
              >
                {splitTitle(section.title).name}
              </span>
            )}
          </div>
          {isAdmin && !reorderingMode && (
            <div
              // Below md a collapsed tile shows only its title: the controls
              // would otherwise take a second line on every closed section.
              // They reappear when the section is expanded.
              className={`${ROW_CONTROLS_CLASS} ${
                features.privateToggle || !noticeLocked ? ROW_CONTROLS_DIVIDER_CLASS : ""
              } ${collapsed ? "max-md:hidden" : ""}`}
              {...(tagFirstItem ? { "data-tour": "edit-section-controls" } : {})}
            >
              {features.privateToggle && (
                <ItemPrivacyToggle
                  isPrivate={section.isPrivate}
                  onToggle={onTogglePrivate}
                  locked={noticeLocked}
                  lockReason={NOTICE_LOCKED_HINT}
                  title={
                    noticeLocked
                      ? NOTICE_LOCKED_HINT
                      : section.isPrivate
                        ? "Make section content public"
                        : "Make section content private (section title still shown)"
                  }
                  aria-label={
                    section.isPrivate
                      ? "Section is private — tap to make public"
                      : "Section is public — tap to make private"
                  }
                  data-tour-click="edit-lock-toggle"
                  data-tour={tagFirstItem ? "edit-section-privacy-toggle" : undefined}
                />
              )}
              {!noticeLocked && (
                <span {...(tagFirstItem ? { "data-tour": "edit-section-delete" } : {})}>
                  <ItemRowTrashButton onClick={onRemove} title="Delete section" />
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <motion.div
        initial={false}
        animate={{ height: (reorderingMode || collapsed) ? 0 : "auto", opacity: (reorderingMode || collapsed) ? 0 : 1 }}
        transition={panelTransition}
        style={{ overflow: "hidden" }}
        inert={reorderingMode || collapsed}
      >
        <div className="py-3 pl-5 pr-3 space-y-3">
          <motion.div
            initial={false}
            animate={{ height: section.isPrivate ? "auto" : 0, opacity: section.isPrivate ? 1 : 0 }}
            transition={{ duration: 0.35, ease: "easeInOut" }}
            style={{ overflow: "hidden" }}
          >
            <div
              style={{
                color: "rgba(255,255,255,0.85)",
                fontSize: editSize("preview"),
                fontFamily: "var(--font-display)",
                paddingBottom: "0.25rem",
              }}
            >
              This entire section is private — only the section title &ldquo;{section.title}&rdquo; will be shown to the public.
            </div>
          </motion.div>
          {/* Description tile — shown first, optionally private */}
          {hasDescription && (
            <SectionTextTile
              label="Description"
              html={section.description!}
              isAdmin={isAdmin}
              onEdit={() => setEditingDescription(true)}
              onClear={() => onUpdateDescription("")}
              tintColor={section.descriptionIsPrivate ? "red" : undefined}
              rightControl={isAdmin ? (
                <>
                  {showReview && (
                    <ItemStatusToggle
                      ready={!!section.descriptionIsReady}
                      onToggle={() => onUpdateDescriptionIsReady(!section.descriptionIsReady)}
                      title={section.descriptionIsReady ? "Mark as draft" : "Mark as ready"}
                    />
                  )}
                  {features.privateToggle && (
                    <ItemPrivacyToggle
                      isPrivate={section.descriptionIsPrivate}
                      onToggle={() => onUpdateDescriptionIsPrivate(!section.descriptionIsPrivate)}
                      title={section.descriptionIsPrivate ? "Make public" : "Make private"}
                      aria-label={
                        section.descriptionIsPrivate
                          ? "Section description is private — tap to make public"
                          : "Section description is public — tap to make private"
                      }
                    />
                  )}
                </>
              ) : undefined}
            />
          )}
          <DndContext
            id={`dnd-section-${section.id}`}
            collisionDetection={closestCenter}
            onDragStart={handleItemDragStart}
            onDragCancel={() => setDraggingMovableItemId(null)}
            onDragEnd={(event) => {
              const wasDraggingMovable = draggingMovableItemId !== null;
              setDraggingMovableItemId(null);
              const { active, over } = event;
              if (!over) return;
              const activeId = String(active.id);
              const overId = String(over.id);
              // Dropped on the move-to-another-section tile: hand off to the
              // caller instead of treating this as a reorder, and skip the
              // rest of the (sortable-only) drop handling below entirely.
              if (wasDraggingMovable && overId === moveZoneId) {
                onRequestMoveItem?.(activeId);
                return;
              }
              if (active.id === over.id) return;
              const activeIdx = combinedIds.indexOf(activeId);
              const overIdx = combinedIds.indexOf(overId);
              if (activeIdx === -1 || overIdx === -1) return;
              const newCombined = arrayMove(combinedIds, activeIdx, overIdx);
              const newMotionIdx = newCombined.indexOf(MOTION_ID);
              if (canShowMotion && newMotionIdx !== -1 && newMotionIdx !== motionPos) {
                onUpdateMotionSortOrder?.(newMotionIdx);
              }
              if (activeId !== MOTION_ID) {
                const newItemOrder = newCombined.filter(id => id !== MOTION_ID);
                const oldItemIdx = itemIds.indexOf(activeId);
                const newItemIdx = newItemOrder.indexOf(activeId);
                if (oldItemIdx !== newItemIdx) {
                  const effectiveOverId = itemIds[newItemIdx];
                  if (effectiveOverId && effectiveOverId !== activeId) {
                    onReorderItems(activeId, effectiveOverId);
                  }
                }
              }
            }}
          >
            {/* Include the move zone in the sortable index space (but not in
                combinedIds' rendered rows) whenever it's showing. dnd-kit's
                SortableContext derives overIndex from items.indexOf(over.id);
                left out, hovering the move zone gives overIndex -1, and
                verticalListSortingStrategy's rects[-1] lookup comes back
                undefined and returns null — so the dragged tile's own
                transform resets to none and it visually snaps back to its
                original slot while still legitimately "over" the zone
                underneath (onDragEnd's over.id is unaffected either way,
                which is why holding it there and releasing still moves the
                item — only the drag preview was wrong). */}
            <SortableContext
              items={draggingMovableItemId ? [...combinedIds, moveZoneId] : combinedIds}
              strategy={verticalListSortingStrategy}
            >
              {combinedIds.map((id) => {
                if (id === MOTION_ID) {
                  return (
                    <SortableMotionTile
                      key={MOTION_ID}
                      id={MOTION_ID}
                      section={section}
                      isAdmin={isAdmin}
                      rightControl={motionRightControl}
                      onEdit={() => setEditingMotion(true)}
                      onClear={() => onUpdateMotion("")}
                    />
                  );
                }
                const item = section.items.find(i => i.id === id);
                if (!item) return null;
                const itemHref = getItemEditHref?.(item);
                const editorPanel = renderItemEditor && editingItemId === item.id ? renderItemEditor(item) : null;
                const itemIdx = itemIds.indexOf(id);
                return (
                  <div key={item.id}>
                    <SortableItem
                      item={item}
                      canEdit={isAdminOrAbove || (!staffReadOnly && item.status === "DRAFT")}
                      noticeLocked={noticeLocked}
                      canMarkReady={canMarkReady}
                      features={features}
                      sectionIsPrivate={section.isPrivate}
                      editHref={itemHref}
                      onWarmItem={onWarmItemEdit ? () => onWarmItemEdit(item) : undefined}
                      onSelect={onItemSelect ? () => onItemSelect(item) : undefined}
                      onToggleStatus={onToggleItemStatus ? (status) => onToggleItemStatus(item.id, status) : undefined}
                      onTogglePrivate={() => onToggleItemPrivate(item.id)}
                      onRemove={() => onRemoveItem(item.id)}
                      dataTour={tagFirstItem && itemIdx === 0 ? "edit-agenda-item" : undefined}
                    />
                    {editorPanel}
                  </div>
                );
              })}
            </SortableContext>

            {/* Add Item is the only one of these three that changes notice —
                a section description and a recommended action are supporting
                material and stay open after publication. Rendered inside
                this DndContext (not just visually in its place) so the move
                tile's useDroppable subscribes to the right drag context —
                DndContext has no DOM output of its own, so this produces the
                exact same markup as rendering it after </DndContext> would. */}
            {draggingMovableItemId ? (
              <div className="flex flex-col md:flex-row md:flex-wrap items-stretch gap-2">
                <MoveDropZone id={moveZoneId} />
              </div>
            ) : (
              !staffReadOnly &&
              ((!!onAddItem && !noticeLocked) ||
                (isAdmin && !hasDescription) ||
                (isAdmin && showMotion && !hasMotion)) && (
                <div className="flex flex-col md:flex-row md:flex-wrap items-stretch gap-2">
                  {onAddItem && !noticeLocked && (
                    <Button
                      variant="outline"
                      onClick={onAddItem}
                      {...(tagFirstItem ? { "data-tour": "edit-section-add-item" } : {})}
                      className="h-auto w-full md:flex-1 min-w-[8rem] py-3 rounded-lg border-dashed bg-card text-text-light transition-transform active:scale-[0.98]"
                      style={{ fontSize: editSize("dropRow") }}
                    >
                      + Add Item
                    </Button>
                  )}
                  {isAdmin && !hasDescription && (
                    <Button
                      variant="outline"
                      onClick={() => setEditingDescription(true)}
                      className="h-auto w-full md:w-auto md:px-3 py-3 rounded-md border-dashed bg-card text-text-light transition-transform active:scale-[0.98]"
                      style={{ fontSize: editSize("dropRow") }}
                    >
                      + Description
                    </Button>
                  )}
                  {isAdmin && showMotion && !hasMotion && (
                    <Button
                      variant="outline"
                      data-tour="section-motion"
                      onClick={() => setEditingMotion(true)}
                      className="h-auto w-full md:w-auto md:px-3 py-3 rounded-md border-dashed bg-card text-text-light transition-transform active:scale-[0.98]"
                      style={{ fontSize: editSize("dropRow") }}
                    >
                      + Recommended Action
                    </Button>
                  )}
                </div>
              )
            )}
          </DndContext>
        </div>
      </motion.div>

      {/* Recommended Action edit modal */}
      {editingMotion && (
        <SectionTextEditModal
          title="Edit Recommended Action"
          html={section.motion ?? ""}
          onSave={(html) => { onUpdateMotion(html); onUpdateMotionIsReady(!showReview); }}
          onSaveReady={showReview ? (html) => { onUpdateMotion(html); onUpdateMotionIsReady(true); } : undefined}
          onClose={() => setEditingMotion(false)}
          onGenerate={onGenerateMotion}
          renderTextEditor={renderTextEditor}
        />
      )}

      {/* Description edit modal */}
      {editingDescription && (
        <SectionTextEditModal
          title="Edit Section Description"
          html={section.description ?? ""}
          onSave={(html) => { onUpdateDescription(html); onUpdateDescriptionIsReady(!showReview); }}
          onSaveReady={showReview ? (html) => { onUpdateDescription(html); onUpdateDescriptionIsReady(true); } : undefined}
          onClose={() => setEditingDescription(false)}
          renderTextEditor={renderTextEditor}
        />
      )}
    </div>
  );
}

export { arrayMove };
