"use client";

import { useEditor, EditorContent } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildEditorExtensions } from "@/components/tiptap-extensions";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSavedSelectionRef } from "@/components/tiptap-block-type-control";
import { TipTapToolbarButtons, TOOLBAR_TILE_BACKGROUND } from "@/components/tiptap-toolbar";
import { useIsMobile } from "@/lib/use-is-mobile";
import { useMinutesSpeakers } from "@/lib/minutes-speakers-context";
import { NameNudge, setNameNudgePhrases } from "@/components/tiptap-name-nudge";
import NameReplaceBubble from "@/components/name-replace-bubble";
import { cn } from "@/lib/utils";
import { syncExternalContent } from "@/components/rich-text-sync";

interface RichTextEditorProps {
  content: string;
  onChange: (html: string) => void;
  editable?: boolean;
  placeholder?: string;
  features?: "full" | "lists-and-tables";
  /** Show the Link button. Off: this is the minutes editor, where a link has
   *  no place in the printed record. */
  links?: boolean;
  /** Caps the editor's content area height; scrollbar appears past this.
   *  Toolbar (if any) stays pinned above the scrolling area. */
  maxHeight?: string;
  /** Removes the outer border and background — use when the parent already provides a container. */
  bare?: boolean;
  /**
   * Field name ("Notes") rendered inside the toolbar pill, to the left of the
   * tools and separated by a divider — the item editor's merged label
   * treatment (DescriptionEditor's `mergeLabelIntoToolbar`), so a minutes card
   * doesn't need a separate label row above the field. The writing area then
   * gets its own bordered box below the pill.
   */
  headerLabel?: React.ReactNode;
  /**
   * Drop the field's own outer border/rounding/background — for a host that
   * stacks this field directly against sibling fields (a motion field, a
   * vote grid) inside one shared card and wants them to read as one
   * continuous surface instead of separate boxes with gaps between. The
   * toolbar row's own bottom border stays, so it still reads as a header
   * over the writing area; only the OUTER box goes. No effect without
   * `headerLabel` — a host not offering a shared card has no shared border
   * to attach to. See MinutesModePanel's item/section cards.
   */
  attached?: boolean;
  /**
   * Opts out of auto-opening the fullscreen editor on focus on mobile (see
   * onFocus below) — for a host that already renders its own fullscreen (or
   * mobile-full-bleed) shell, like a ModalShell with mobileFullscreen, where
   * a second, nested fullscreen dialog on every tap would be worse than the
   * cramped-toolbar problem it's meant to solve. See DescriptionEditor's
   * matching `frameless` / `disableMobileAutoFullscreen` for the same idea.
   */
  disableMobileAutoFullscreen?: boolean;
  /**
   * The merged label/tools row's fill. Defaults to the toolbar grey; a host
   * whose own background IS that grey (Draft Minutes' section tile) passes a
   * lighter one so the row doesn't disappear into it.
   */
  headerBackground?: string;
}

/** The app's large editing-surface footprint, so "expand to fullscreen" opens at the same size as the
 * other large editing surfaces rather than inventing a second dimension. */
const FULLSCREEN_FOOTPRINT =
  "max-w-[100vw] md:max-w-[1080px] h-[100dvh] md:h-[min(90vh,950px)] rounded-none md:rounded-lg";

export default function RichTextEditor({
  content,
  onChange,
  editable = true,
  placeholder = "Start writing minutes...",
  features = "full",
  links = false,
  maxHeight,
  bare = false,
  headerLabel,
  attached = false,
  disableMobileAutoFullscreen = false,
  headerBackground = TOOLBAR_TILE_BACKGROUND,
}: RichTextEditorProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const isMobile = useIsMobile();
  // Whether tapping into this field on mobile jumps straight to the
  // fullscreen editor (see onFocus below). When it does, the inline toolbar
  // is redundant — hidden on mobile too everywhere this is true.
  const mobileTapOpensFullscreen = editable && !disableMobileAutoFullscreen;
  // Inside a MinutesSpeakersProvider (the Draft Minutes editors) the field
  // underlines likely speaker placeholders and offers "Replace with name" on
  // a selection. Everywhere else this is null and the field is unchanged.
  const speakers = useMinutesSpeakers();
  const nameNudge = speakers !== null && editable;
  const extensions = useMemo(
    () => [...buildEditorExtensions(features, placeholder), ...(nameNudge ? [NameNudge] : [])],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [features, nameNudge]
  );

  // Set synchronously inside onUpdate, before the parent's state has a
  // chance to flow back down as a new `content` prop — see the sync effect
  // below.
  const isOwnUpdateRef = useRef(false);
  const savedSelectionRef = useSavedSelectionRef();
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    content,
    editable,
    onUpdate: ({ editor }) => {
      isOwnUpdateRef.current = true;
      onChange(editor.getHTML());
    },
    onFocus: () => {
      // See the matching comment in description-editor.tsx: on mobile the
      // keyboard covers roughly half the viewport, and the page scrolling
      // the caret into view drags this field's toolbar off-screen with it.
      // The fullscreen dialog's toolbar is pinned above an independently
      // scrolling area instead, so it can't scroll away. Skipped for a host
      // that's already fullscreen on mobile on its own — see
      // disableMobileAutoFullscreen above.
      if (isMobile && mobileTapOpensFullscreen) setFullscreen(true);
    },
    onBlur: ({ editor }) => {
      savedSelectionRef.current = { from: editor.state.selection.from, to: editor.state.selection.to };
    },
  });

  // TipTap reads `content` only at mount. When the parent replaces it
  // programmatically (e.g. the "Use this" button in AiNotesReviewModal),
  // sync it in. Guarded by isOwnUpdateRef, not just the HTML diff: onChange
  // round-trips through the parent's own state, and fast consecutive edits
  // can flush a render whose `content` prop is already one edit behind the
  // editor's live document by the time this effect runs. Diffing against
  // editor.getHTML() alone would read that as an external change and stomp
  // the newer, in-editor content with the stale prop — corrupting the
  // document. isOwnUpdateRef is what tells this effect "skip once, this
  // round-trip is our own edit."
  useEffect(() => {
    if (editor) syncExternalContent(editor, content, isOwnUpdateRef);
  }, [content, editor]);

  // The phrase list arrives after mount; hand it to the underline plugin.
  const phrases = speakers?.phrases;
  useEffect(() => {
    if (editor && nameNudge && phrases) setNameNudgePhrases(editor, phrases);
  }, [editor, nameNudge, phrases]);

  // Re-focus whenever fullscreen opens — the dialog mounts a new
  // EditorContent, so the editor's DOM focus doesn't carry over on its own.
  // No position argument: this restores focus at wherever the selection
  // already is (e.g. exactly where a tap landed) rather than moving the
  // cursor. Paired with onOpenAutoFocus below — without that, Radix moves
  // focus to the dialog shell right after this runs and undoes it.
  useEffect(() => {
    // Not on a destroyed instance (see syncExternalContent): its command
    // manager is gone, and the replacement editor reruns this effect.
    if (fullscreen && editor && !editor.isDestroyed) {
      editor.chain().focus().run();
    }
  }, [fullscreen, editor]);

  if (!editor) return null;

  // The one text toolbar — same buttons in the same order as the item
  // editor's fields (src/components/tiptap-toolbar.tsx).
  const toolButtons = (
    <TipTapToolbarButtons
      editor={editor}
      savedSelectionRef={savedSelectionRef}
      headingsEnabled={features === "full"}
      linkEnabled={links}
      // "lists-and-tables" mode disables italic on the editor itself (see
      // the StarterKit config above) — only "full" actually has the mark.
      italicEnabled={features === "full"}
      fullscreen={fullscreen}
      onToggleFullscreen={() => setFullscreen((f) => !f)}
    />
  );

  const editorContent = (
    <>
      {nameNudge && speakers && (
        <NameReplaceBubble
          editor={editor}
          speakers={speakers.speakers}
          loaded={speakers.loaded}
          recent={speakers.recent}
          onUsed={speakers.noteUsed}
        />
      )}
      <EditorContent
        editor={editor}
        className={`prose max-w-none${maxHeight && !fullscreen ? " bd-blue-scroll" : ""}`}
        style={{
          // Matches the item editor's writing area (px-4 py-3) when the label
          // rides in the toolbar pill above it.
          padding: headerLabel ? "0.75rem 1rem" : bare ? "0.5rem 0.75rem" : "1rem 1.5rem",
          minHeight: fullscreen
            ? undefined
            : features === "lists-and-tables"
              ? "120px"
              : bare
                ? "6rem"
                : "400px",
          height: fullscreen ? "100%" : undefined,
          maxHeight: fullscreen ? undefined : maxHeight,
          overflowY: fullscreen ? "auto" : maxHeight ? "auto" : undefined,
          fontSize: "1rem",
          lineHeight: "1.75",
          color: "var(--text)",
        }}
      />
    </>
  );

  if (fullscreen) {
    return (
      <Dialog open onOpenChange={(v) => { if (!v) setFullscreen(false); }}>
        {/* The X sits at the dialog's top right (what pr-14 on the header row
            below clears) and leaves fullscreen, same as the toolbar's own
            minimise button. */}
        <DialogContent
          showCloseButton
          onOpenAutoFocus={(e) => e.preventDefault()}
          className={cn(FULLSCREEN_FOOTPRINT, "flex flex-col gap-0 p-0")}
        >
          <DialogTitle className="sr-only">
            {typeof headerLabel === "string" ? headerLabel : "Edit content"}
          </DialogTitle>
          {editable && (
            <div
              className="flex items-center gap-2 pl-4 pr-14 py-3 flex-wrap shrink-0"
              style={{ borderBottom: "1px solid var(--border)", background: "var(--surface)" }}
            >
              {headerLabel ? (
                // The collapsed field's pill: the label, a divider, then the
                // tools. Expanding a field should move it, not redraw its
                // toolbar somewhere else. On mobile the label moves above the
                // pill instead — same split as the collapsed layout below.
                <div className="flex w-full min-w-0 flex-col gap-1.5 md:w-auto md:flex-1 md:flex-row md:items-center md:gap-2 md:flex-wrap">
                  <div className="md:hidden">{headerLabel}</div>
                  <div
                    className="flex w-full min-w-0 max-w-full items-start gap-0.5 rounded-lg pl-1.5 pr-1.5 py-1 md:w-auto md:items-center md:pl-3"
                    style={{ background: TOOLBAR_TILE_BACKGROUND }}
                  >
                    <div className="hidden items-center gap-0.5 md:flex">
                      {headerLabel}
                      <div className="w-px h-4 mx-1.5 shrink-0" style={{ background: "var(--border)" }} />
                    </div>
                    <div className="min-w-0 flex-1">{toolButtons}</div>
                  </div>
                </div>
              ) : (
                <div
                  className="w-full min-w-0 rounded-lg px-1.5 py-1"
                  style={{ background: TOOLBAR_TILE_BACKGROUND }}
                >
                  {toolButtons}
                </div>
              )}
            </div>
          )}
          <div className="flex-1 overflow-y-auto">{editorContent}</div>
        </DialogContent>
      </Dialog>
    );
  }

  // Label merged into the tools row, and that row attached to the top of the
  // same bordered box as the writing area — one continuous field instead of
  // a toolbar pill floating above a second, separately-bordered box.
  if (headerLabel) {
    return (
      <div
        className={attached ? "richtext-field-attached" : "rounded-lg overflow-hidden"}
        style={attached ? undefined : { border: "1px solid var(--border-light)", background: "var(--card)" }}
      >
        {/* Desktop: label merged into the tools row, divider between.
            Mobile: label moves to its own row above the tools instead, so
            it's never competing with the toolbar for width. And when a tap
            here jumps straight to the fullscreen editor, the tools row
            doesn't render on mobile at all — see mobileTapOpensFullscreen. */}
        <div
          className="flex flex-col gap-1.5 px-3 py-2 md:flex-row md:flex-wrap md:items-center md:gap-2 md:py-1.5"
          style={{ borderBottom: "1px solid var(--border-light)", background: headerBackground }}
        >
          <div className="md:hidden">{headerLabel}</div>
          <div
            className={cn(
              mobileTapOpensFullscreen ? "hidden md:flex" : "flex",
              "min-w-0 max-w-full items-center gap-0.5"
            )}
          >
            <div className="hidden items-center gap-0.5 md:flex">{headerLabel}</div>
            {editable && (
              <>
                <div className="hidden md:block w-px h-4 mx-1.5 shrink-0" style={{ background: "var(--border)" }} />
                <div className="min-w-0">{toolButtons}</div>
              </>
            )}
          </div>
        </div>
        {editorContent}
      </div>
    );
  }

  return (
    <div
      className={bare ? "" : "rounded-lg overflow-hidden"}
      style={bare ? {} : { border: "1px solid var(--border-light)", background: "var(--card)" }}
    >
      {editable && (
        <div
          className={cn(
            mobileTapOpensFullscreen ? "hidden md:flex" : "flex",
            "items-center gap-0.5 flex-wrap px-2 py-1.5"
          )}
          style={{
            borderBottom: "1px solid var(--border-light)",
            background: bare ? "var(--card)" : "var(--surface-warm)",
          }}
        >
          {toolButtons}
        </div>
      )}
      {editorContent}
    </div>
  );
}
