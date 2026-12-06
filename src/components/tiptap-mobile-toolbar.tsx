"use client";

import { useState, type ReactNode } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  ArrowDownFromLine,
  ArrowLeftFromLine,
  ArrowRightFromLine,
  ArrowUpFromLine,
  Bot,
  Columns3,
  Link2,
  Loader2,
  Mic,
  MoreHorizontal,
  PanelTop,
  Rows3,
  Table as TableIcon,
  Trash2,
} from "lucide-react";
import { useLinkControl, LinkPopover } from "@/components/tiptap-link-control";
import {
  applyBlockType,
  currentBlockType,
  BlockTypeSelect,
  useSavedSelectionRef,
  type BlockType,
} from "@/components/tiptap-block-type-control";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/** Matches TOOLBAR_TILE_BACKGROUND in tiptap-toolbar.tsx — kept as a local
 *  copy rather than an import from there to avoid a circular import, since
 *  that module imports this one for TipTapMobileExtras. */
const TOOLBAR_TILE_BACKGROUND = "var(--surface-container-highest, #e0e3e5)";

interface Props {
  editor: Editor;
  savedSelectionRef: ReturnType<typeof useSavedSelectionRef>;
  headingsEnabled?: boolean;
  linkEnabled?: boolean;
  pointSizes?: boolean;
  onGenerate?: () => void;
  generating?: boolean;
  onDictate?: () => void;
  onDelete?: () => void;
  /** Attachment / upload icons — shown in this sheet on mobile only. */
  toolbarExtra?: ReactNode;
}

/**
 * Mobile-only companions to TipTapToolbarButtons: a "More" sheet holding
 * everything the idle bar doesn't have room for (text style, table,
 * Generate, Dictate, Delete, attachments), and a Link bubble that floats
 * above a text selection instead of waiting in the sheet. Bold, Italic and
 * the two list toggles live directly in the idle bar now, so they don't need
 * a mobile companion of their own. Desktop's full row already has room for
 * all of this, so both render nothing there (see the md:hidden / shouldShow
 * gates below).
 */
export function TipTapMobileExtras({
  editor,
  savedSelectionRef,
  headingsEnabled = true,
  linkEnabled = true,
  pointSizes = false,
  onGenerate,
  generating = false,
  onDictate,
  onDelete,
  toolbarExtra,
}: Props) {
  return (
    <>
      <MoreSheet
        editor={editor}
        savedSelectionRef={savedSelectionRef}
        headingsEnabled={headingsEnabled}
        pointSizes={pointSizes}
        onGenerate={onGenerate}
        generating={generating}
        onDictate={onDictate}
        onDelete={onDelete}
        toolbarExtra={toolbarExtra}
      />
      {linkEnabled && <SelectionBubble editor={editor} />}
    </>
  );
}

function MoreSheet({
  editor,
  savedSelectionRef,
  headingsEnabled,
  pointSizes,
  onGenerate,
  generating,
  onDictate,
  onDelete,
  toolbarExtra,
}: Props) {
  const [open, setOpen] = useState(false);
  const state = useEditorState({
    editor,
    selector: (ctx) => ({
      blockType: currentBlockType(ctx.editor),
      isInTable: ctx.editor?.isActive("table") ?? false,
    }),
  });
  const blockType = state?.blockType ?? "paragraph";
  const isInTable = state?.isInTable ?? false;

  const setBlockType = (type: BlockType) => {
    applyBlockType(editor, savedSelectionRef, type);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        title={generating ? "Generating…" : "More formatting"}
        aria-pressed={open}
        // The sheet closes when Generate is tapped, so its own spinner is never
        // seen and the desktop Generate button is hidden here: this trigger
        // carries the busy cue while the call runs.
        aria-busy={generating || undefined}
        onClick={() => setOpen(true)}
        className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded transition-colors hover:bg-black/[0.06] md:hidden"
        style={{
          background: open ? "rgba(0,0,0,0.08)" : undefined,
          color: "var(--text)",
          border: "none",
          cursor: "pointer",
        }}
      >
        {generating ? (
          <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} aria-hidden="true" />
        ) : (
          <MoreHorizontal className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        )}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          overlayClassName="bg-black/40"
          className="fixed inset-x-0 bottom-0 left-0 top-auto z-50 w-full max-w-none translate-x-0 translate-y-0 rounded-none rounded-t-2xl border-t p-0 shadow-lg data-[state=closed]:slide-out-to-bottom-8 data-[state=open]:slide-in-from-bottom-8"
          style={{ borderColor: "var(--border)", background: "var(--card)" }}
        >
          <DialogTitle className="sr-only">More formatting options</DialogTitle>
          <div className="mx-auto mb-1 mt-2.5 h-1 w-9 shrink-0 rounded-full" style={{ background: "var(--border)" }} />
          <div className="pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {/* Lists left this menu for their own toolbar buttons, so with
                headings off it would be a one-item picker. */}
            {headingsEnabled && (
              <>
                <BlockTypeSelect
                  value={blockType}
                  onChange={setBlockType}
                  headingsEnabled={headingsEnabled}
                  pointSizes={pointSizes}
                  variant="sheet"
                />
                <Hair />
              </>
            )}
            <SheetRow
              icon={<TableIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
              label="Insert table"
              sub="Row & column tools appear once you're in one"
              onClick={() => {
                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                setOpen(false);
              }}
            />
            {isInTable && (
              <>
                <SheetRow
                  icon={<ArrowUpFromLine className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Add row above"
                  onClick={() => editor.chain().focus().addRowBefore().run()}
                />
                <SheetRow
                  icon={<ArrowDownFromLine className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Add row below"
                  onClick={() => editor.chain().focus().addRowAfter().run()}
                />
                <SheetRow
                  icon={<ArrowLeftFromLine className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Add column left"
                  onClick={() => editor.chain().focus().addColumnBefore().run()}
                />
                <SheetRow
                  icon={<ArrowRightFromLine className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Add column right"
                  onClick={() => editor.chain().focus().addColumnAfter().run()}
                />
                <SheetRow
                  icon={<PanelTop className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Toggle header row"
                  onClick={() => editor.chain().focus().toggleHeaderRow().run()}
                />
                <SheetRow
                  icon={<Rows3 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Delete row"
                  danger
                  onClick={() => editor.chain().focus().deleteRow().run()}
                />
                <SheetRow
                  icon={<Columns3 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Delete column"
                  danger
                  onClick={() => editor.chain().focus().deleteColumn().run()}
                />
                <SheetRow
                  icon={<TableIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Delete table"
                  danger
                  onClick={() => {
                    editor.chain().focus().deleteTable().run();
                    setOpen(false);
                  }}
                />
              </>
            )}
            {toolbarExtra && (
              <>
                <Hair />
                {/* Don't unmount these on tap — FileUpload's hidden input.click()
                    needs the node to stay mounted through the file-picker
                    gesture. Nested dialogs (consent, Drive) stack above. */}
                <div className="px-4 py-3">
                  <div
                    className="mb-2 text-[0.9375rem] font-semibold"
                    style={{ color: "var(--text)" }}
                  >
                    Attachments
                  </div>
                  <div className="flex items-center gap-0.5">{toolbarExtra}</div>
                </div>
              </>
            )}
            {onGenerate && (
              <>
                <Hair />
                <SheetRow
                  icon={
                    generating ? (
                      <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <Bot className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                    )
                  }
                  label={generating ? "Generating…" : "Generate with AI"}
                  sub="Draft this field from the item's content"
                  disabled={generating}
                  onClick={() => {
                    onGenerate();
                    setOpen(false);
                  }}
                />
              </>
            )}
            {onDictate && (
              <>
                <Hair />
                <SheetRow
                  icon={<Mic className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Dictate"
                  sub="Speak it, then summarize into the field"
                  onClick={() => {
                    onDictate();
                    setOpen(false);
                  }}
                />
              </>
            )}
            {onDelete && (
              <>
                <Hair />
                <SheetRow
                  icon={<Trash2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />}
                  label="Delete content"
                  danger
                  onClick={() => {
                    onDelete();
                    setOpen(false);
                  }}
                />
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SheetRow({
  icon,
  label,
  sub,
  onClick,
  disabled = false,
  danger = false,
}: {
  icon: ReactNode;
  label: string;
  sub?: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
      style={{ border: "none", background: "transparent", cursor: disabled ? "not-allowed" : "pointer" }}
    >
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
        style={{ background: TOOLBAR_TILE_BACKGROUND, color: danger ? "var(--danger)" : "var(--text-muted)" }}
      >
        {icon}
      </span>
      <span className="flex flex-col">
        <span className="text-[0.9375rem] font-semibold" style={{ color: danger ? "var(--danger)" : "var(--text)" }}>
          {label}
        </span>
        {sub && (
          <span className="text-[0.75rem]" style={{ color: "var(--text-light)" }}>
            {sub}
          </span>
        )}
      </span>
    </button>
  );
}

function Hair() {
  return <div className="mx-4 h-px" style={{ background: "var(--border-light)" }} />;
}

function SelectionBubble({ editor }: { editor: Editor }) {
  const linkControl = useLinkControl(editor);

  return (
    <BubbleMenu
      editor={editor}
      className="md:hidden"
      options={{ placement: "top", offset: 10 }}
      shouldShow={({ editor, state }) => {
        // The idle bar already carries Link on desktop — this bubble is a
        // mobile-only shortcut, not a second way to reach it.
        if (typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches) return false;
        if (!editor.isEditable) return false;
        const { from, to, empty } = state.selection;
        if (empty) return false;
        return editor.state.doc.textBetween(from, to).trim().length > 0;
      }}
    >
      <div className="flex items-center gap-0.5 rounded-lg bg-primary-900 p-1 shadow-lg">
        <LinkPopover
          control={linkControl}
          trigger={
            <button
              type="button"
              title="Link"
              onMouseDown={(e) => e.preventDefault()}
              className="flex h-8 w-8 items-center justify-center rounded text-white transition-colors hover:bg-white/10"
              style={{ background: linkControl.isActive ? "rgba(255,255,255,0.16)" : undefined, border: "none", cursor: "pointer" }}
            >
              <Link2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
            </button>
          }
        />
      </div>
    </BubbleMenu>
  );
}
