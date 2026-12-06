"use client";

import { useRef, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { Heading1, Heading2, Heading3, List, ListOrdered, Pilcrow } from "lucide-react";
import { POINT_SIZE_CHOICES, BLOCK_POINT_SIZES } from "@/lib/minutes/text-sizes";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type BlockType = "paragraph" | "h1" | "h2" | "h3" | "bulletList" | "orderedList";

export const BLOCK_TYPE_META: Record<BlockType, { label: string; icon: React.ReactNode }> = {
  paragraph: { label: "Paragraph", icon: <Pilcrow className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
  h1: { label: "Heading 1", icon: <Heading1 className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
  h2: { label: "Heading 2", icon: <Heading2 className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
  h3: { label: "Heading 3", icon: <Heading3 className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
  bulletList: { label: "Bullet list", icon: <List className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
  orderedList: { label: "Numbered list", icon: <ListOrdered className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" /> },
};

export function currentBlockType(editor: Editor | null | undefined): BlockType {
  if (!editor) return "paragraph";
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  if (editor.isActive("bulletList")) return "bulletList";
  if (editor.isActive("orderedList")) return "orderedList";
  return "paragraph";
}

/**
 * The block-type Select's trigger is a real button — clicking it moves DOM
 * focus there (Radix doesn't preventDefault its own mousedown), which blurs
 * the ProseMirror view. Chromium then collapses the document's live
 * selection instead of leaving it alone, so by the time a block type is
 * picked, the selection the user actually made is gone. Wire the returned
 * ref's value into the editor's onBlur (`savedSelectionRef.current = {
 * from: editor.state.selection.from, to: editor.state.selection.to }`) and
 * pass the same ref to setBlockType, which restores it before acting.
 */
export function useSavedSelectionRef() {
  return useRef<{ from: number; to: number } | null>(null);
}

/**
 * Applies a block-type change to this editor. Call from an event handler —
 * e.g. `const setBlockType = (type: BlockType) => applyBlockType(editor,
 * savedSelectionRef, type);` — not directly during render, since it reads
 * savedSelectionRef.current.
 *
 * Handles list entry/exit (flatten a heading before entering a list, exit a
 * list before becoming a heading/paragraph) and clamps the selection after
 * conversion — StarterKit's TrailingNode extension can append a fresh empty
 * paragraph right after a conversion, and when the pre-conversion selection
 * reached the end of the document (e.g. after Ctrl+A on a short field),
 * ProseMirror maps that selection's end forward into the newly-inserted
 * node, since the insertion point sits exactly at the old end-of-document
 * boundary. Left alone, the next block-type pick would act on that empty
 * trailing paragraph instead of the content that was just converted.
 */
export function applyBlockType(
  editor: Editor,
  savedSelectionRef: RefObject<{ from: number; to: number } | null>,
  type: BlockType
) {
  const saved = savedSelectionRef.current;
  if (saved) {
    const docSize = editor.state.doc.content.size;
    const from = Math.min(saved.from, docSize);
    const to = Math.min(saved.to, docSize);
    const sel = TextSelection.create(editor.state.doc, Math.min(from, to), Math.max(from, to));
    editor.view.dispatch(editor.state.tr.setSelection(sel));
  }

  const isBulletListNow = editor.isActive("bulletList");
  const isOrderedListNow = editor.isActive("orderedList");
  const current = currentBlockType(editor);

  const chain = editor.chain().focus();
  const targetIsList = type === "bulletList" || type === "orderedList";
  const inList = isBulletListNow || isOrderedListNow;

  if (inList && !targetIsList) {
    // Leaving a list for a heading or plain paragraph — exit the list
    // first, or the result is a heading nested inside a bullet.
    if (isBulletListNow) chain.toggleBulletList();
    else chain.toggleOrderedList();
  } else if (!inList && targetIsList && current !== "paragraph") {
    // Entering a list from a heading — flatten to a paragraph first, or
    // the new bullet inherits the heading's size.
    chain.setParagraph();
  }

  switch (type) {
    case "paragraph": chain.setParagraph(); break;
    case "h1": chain.setHeading({ level: 1 }); break;
    case "h2": chain.setHeading({ level: 2 }); break;
    case "h3": chain.setHeading({ level: 3 }); break;
    case "bulletList": chain.toggleBulletList(); break;
    case "orderedList": chain.toggleOrderedList(); break;
  }
  chain.run();

  const doc = editor.state.doc;
  const last = doc.lastChild;
  if (last && last.type.name === "paragraph" && last.content.size === 0 && doc.childCount > 1) {
    const contentEnd = doc.content.size - last.nodeSize;
    const { from, to } = editor.state.selection;
    if (to > contentEnd) {
      const clampedTo = Math.min(to, contentEnd);
      const clampedFrom = Math.min(from, clampedTo);
      const sel = TextSelection.create(doc, clampedFrom, clampedTo);
      editor.view.dispatch(editor.state.tr.setSelection(sel));
    }
  }
}

export function BlockTypeSelect({
  value,
  onChange,
  headingsEnabled = true,
  triggerClassName,
  /** Full-width sheet row with "Text style" + current type, vs idle-bar icon. */
  variant = "toolbar",
  pointSizes = false,
}: {
  value: BlockType;
  onChange: (type: BlockType) => void;
  /** Omit heading options for a StarterKit config with `heading: false`. */
  headingsEnabled?: boolean;
  triggerClassName?: string;
  variant?: "toolbar" | "sheet";
  /**
   * Offer the export sizes as numbers (11, 13, 15, 17 — text-sizes.ts) instead of
   * Paragraph and Heading 1–3. The same four block types underneath; only the
   * face of the control changes, so no size outside them can be picked.
   */
  pointSizes?: boolean;
}) {
  // Lists are standalone toolbar buttons, not entries here — a bullet toggle
  // buried in a "text style" menu is two clicks for the most-reached-for
  // control in the editor.
  const types: BlockType[] = !headingsEnabled
    ? ["paragraph"]
    : pointSizes
    ? POINT_SIZE_CHOICES.map((c) => c.type)
    : ["paragraph", "h1", "h2", "h3"];

  // A caller still reporting a list (currentBlockType does, honestly) would
  // hand Radix a value with no matching item and blank the trigger, so show
  // those as Paragraph — which is what the block becomes on leaving the list.
  const shown: BlockType = types.includes(value) ? value : "paragraph";
  const meta = BLOCK_TYPE_META[shown];
  const sizeOf = (type: BlockType) =>
    String(BLOCK_POINT_SIZES[type as keyof typeof BLOCK_POINT_SIZES]);
  const shownSize = sizeOf(shown);

  return (
    <Select value={shown} onValueChange={(v) => onChange(v as BlockType)}>
      <SelectTrigger
        title={pointSizes ? "Font size" : "Text style"}
        className={
          triggerClassName ??
          (pointSizes && variant === "toolbar"
            ? "h-7 w-[4.25rem] shrink-0 justify-between gap-0.5 border-none bg-transparent px-1.5 text-[13px] font-medium tabular-nums shadow-none hover:bg-black/[0.06] focus:ring-0 data-[state=open]:bg-black/[0.06] [&>svg]:size-3.5 [&>svg]:opacity-60"
            : variant === "sheet"
            ? "h-auto w-full justify-start gap-3 border-none bg-transparent px-4 py-3 text-left shadow-none hover:bg-black/[0.04] focus:ring-0 [&>svg:last-child]:ml-auto [&>svg:last-child]:opacity-50"
            : "h-7 w-7 shrink-0 justify-center gap-0 border-none bg-transparent p-0 shadow-none hover:bg-black/[0.06] focus:ring-0 data-[state=open]:bg-black/[0.06] [&>svg]:hidden")
        }
      >
        <SelectValue>
          {variant === "sheet" ? (
            <span className="flex min-w-0 items-center gap-3">
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                style={{ background: "var(--surface-container-highest, #e0e3e5)", color: "var(--text-muted)" }}
              >
                {meta.icon}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-[0.9375rem] font-semibold" style={{ color: "var(--text)" }}>
                  {pointSizes ? "Font size" : "Text style"}
                </span>
                <span className="text-[0.75rem]" style={{ color: "var(--text-light)" }}>
                  {pointSizes ? `${shownSize} pt` : meta.label}
                </span>
              </span>
            </span>
          ) : pointSizes ? (
            <span>{shownSize}</span>
          ) : (
            meta.icon
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
        {types.map((type) => (
          <SelectItem key={type} value={type}>
            {pointSizes ? (
              <span className="tabular-nums">
                {sizeOf(type)}
                {POINT_SIZE_CHOICES.find((c) => c.type === type)?.note ? (
                  <span className="text-text-muted">
                    {" "}({POINT_SIZE_CHOICES.find((c) => c.type === type)?.note})
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="flex items-center gap-2">
                {BLOCK_TYPE_META[type].icon}
                {BLOCK_TYPE_META[type].label}
              </span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
