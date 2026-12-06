"use client";

import type { ReactNode } from "react";
import { motion } from "framer-motion";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Attachment } from "@/lib/types";

/** Spread onto whatever element a `renderRow` implementation wants to use as
 *  its drag handle. Handed out (not rendered here) so each caller can place
 *  the handle inside its own tile markup — e.g. immediately to the left of a
 *  file-type icon — instead of every row getting wrapped in a second box. */
export type DragHandleProps = Pick<ReturnType<typeof useSortable>, "attributes" | "listeners">;

function SortableAttachmentRow({
  id,
  attachment,
  canEdit,
  renderRow,
}: {
  id: string;
  attachment: Attachment;
  canEdit: boolean;
  renderRow: (attachment: Attachment, dragHandle: DragHandleProps | null) => ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 10 : undefined,
        position: isDragging ? "relative" : undefined,
      }}
    >
      {renderRow(attachment, canEdit ? { attributes, listeners } : null)}
    </div>
  );
}

/**
 * Attachment reorder list. Isolated so @dnd-kit and framer-motion stay out of
 * the item editor's first-paint chunk; the editor dynamic()-imports this only
 * when a group actually has files.
 *
 * Purely a positioning wrapper — no background, border, or padding of its
 * own. `renderRow` owns the entire visual tile, including where (and
 * whether) it places the drag handle it's handed via the second argument.
 */
export default function SortableAttachmentList({
  listId,
  attachments,
  canEdit,
  justMovedId,
  onReorder,
  renderRow,
  onDragStateChange,
  rowRadius = "0.5rem",
  keepMobileGap = false,
}: {
  listId: string;
  attachments: Attachment[];
  canEdit: boolean;
  justMovedId: string | null;
  onReorder: (reordered: Attachment[]) => void;
  renderRow: (attachment: Attachment, dragHandle: DragHandleProps | null) => ReactNode;
  /** Fired when a drag starts or ends — hosts use this to keep nearby UI visible. */
  onDragStateChange?: (dragging: boolean) => void;
  /**
   * Corner radius of the rows `renderRow` draws. Only the just-moved
   * highlight below needs to know it — a ring at one radius around a tile
   * at another leaves a visible halo at each corner. Defaults to the item
   * editor's own rounded-lg rows.
   */
  rowRadius?: string;
  /**
   * Below `md`, rows normally close their gap and pick up a `divide-y`
   * hairline instead, because they have no fill or border of their own below
   * that breakpoint and the card around the list is already the surface. The
   * full item editor's rows carry their own border down to every breakpoint
   * (see attachmentRowContent), so touching them edge-to-edge would double
   * up their borders into one blurry line — this keeps the same `gap-2`
   * spacing at every width instead for callers whose rows self-bound.
   */
  keepMobileGap?: boolean;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = attachments.findIndex((a) => a.id === active.id);
    const newIdx = attachments.findIndex((a) => a.id === over.id);
    if (oldIdx === -1 || newIdx === -1) return;
    onReorder(
      arrayMove(attachments, oldIdx, newIdx).map((a, i) => ({ ...a, sortOrder: i }))
    );
  };

  return (
    <DndContext
      id={listId}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => onDragStateChange?.(true)}
      onDragCancel={() => onDragStateChange?.(false)}
      onDragEnd={(event) => {
        onDragStateChange?.(false);
        onDragEnd(event);
      }}
    >
      <SortableContext items={attachments.map((a) => a.id)} strategy={verticalListSortingStrategy}>
        {/* Below `md` the rows shed their own tile and become a hairline-ruled
            list, so the gap closes and `divide-y` draws the separators — the
            card around them is already the surface. Callers whose rows carry
            their own border at every width (keepMobileGap) skip that and
            keep the gap instead, so bordered pills don't touch. */}
        <div
          className={
            keepMobileGap
              ? "grid gap-2"
              : "grid gap-2 max-md:gap-0 max-md:divide-y max-md:divide-border-light"
          }
        >
          {attachments.map((attachment) => (
            <motion.div
              key={attachment.id}
              // min-w-0: a grid item defaults to min-width:auto, which lets
              // an unbreakable child (a long filename) widen the track and
              // overflow the pane instead of truncating inside it.
              className="min-w-0"
              animate={
                justMovedId === attachment.id
                  ? { boxShadow: "0 0 0 3px rgba(234,179,8,0.7)" }
                  : { boxShadow: "0 0 0 0px rgba(234,179,8,0)" }
              }
              transition={{ duration: justMovedId === attachment.id ? 0.25 : 1.2, ease: "easeOut" }}
              style={{ borderRadius: rowRadius }}
            >
              <SortableAttachmentRow id={attachment.id} attachment={attachment} canEdit={canEdit} renderRow={renderRow} />
            </motion.div>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
