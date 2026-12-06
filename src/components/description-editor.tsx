"use client";

import { useEditor, EditorContent } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Placeholder from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { ChevronDown } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSavedSelectionRef } from "@/components/tiptap-block-type-control";
import { AiActionsPill, TipTapToolbarButtons, TOOLBAR_TILE_BACKGROUND } from "@/components/tiptap-toolbar";
import { useIsMobile } from "@/lib/use-is-mobile";
import { cn } from "@/lib/utils";
import { syncExternalContent } from "@/components/rich-text-sync";
import { DictationExtension } from "@/components/tiptap-dictation";
import { useEditorDictation } from "@/components/use-editor-dictation";
import { DictationBar } from "@/components/dictation-bar";
import { useCondenseDictation } from "@/components/dictation-condense";

/** Matches `leading-relaxed` + `py-3` on the writing area. */
const EDITOR_LINE_HEIGHT_REM = 1.625;
const EDITOR_PAD_Y_REM = 1.5;

function editorBoxHeight(lines: number): string {
  return `calc(${EDITOR_PAD_Y_REM}rem + ${lines} * ${EDITOR_LINE_HEIGHT_REM}rem)`;
}

/**
 * Room kept free under the text for the AI / dictation pill that floats in
 * the writing area's bottom-right corner, so the last line never runs under it.
 */
const AI_PILL_RESERVE = "2.25rem";

/** The app's large editing-surface footprint, so "expand to fullscreen" opens at the same size as the
 * other large editing surfaces rather than inventing a second dimension. */
const FULLSCREEN_FOOTPRINT =
  "max-w-[100vw] md:max-w-[1080px] h-[100dvh] md:h-[min(90vh,950px)] rounded-none md:rounded-lg";

interface DescriptionEditorProps {
  value: string;
  onChange: (html: string) => void;
  onBlur?: (html: string) => void;
  disabled?: boolean;
  placeholder?: string;
  minHeight?: string;
  /**
   * Cap the inline writing area at this many lines until the user is typing
   * (it grows with the caret) or clicks Show more to read the rest. Used by
   * the item editor's Description / Private note so a long item doesn't shove
   * the rest of the page off-screen on arrival.
   */
  collapseToLines?: number;
  /**
   * Drop the bordered-card chrome: no outer border, background, or rounding,
   * and text aligned flush with the surrounding surface. For hosts that
   * provide their own surface (the add-item composer). Toolbar stays.
   *
   * Also opts out of auto-opening the fullscreen editor on focus on mobile
   * (see onFocus below) — a frameless host already renders inside its own
   * fullscreen shell there, so a second, nested one on every tap would be
   * worse than the cramped-toolbar problem it's meant to solve.
   */
  frameless?: boolean;
  /**
   * Also opts out of auto-opening the fullscreen editor on focus on mobile,
   * same reasoning as `frameless` above — for a bordered (non-frameless)
   * host that still already renders its own fullscreen (or mobile-full-bleed)
   * shell, like the add-item wizard's own Dialog. Split from `frameless`
   * because the two are independent: this is about the host already being
   * fullscreen, not about this editor's own chrome.
   */
  disableMobileAutoFullscreen?: boolean;
  /**
   * Bump this (e.g. a counter incremented on each click) to focus the editor
   * programmatically, caret at the end of its content. For a host whose
   * "open this field" trigger doesn't remount the editor — clicking a pill
   * for a field that's already open won't refire a plain focus-on-mount
   * effect, since nothing actually mounts.
   */
  focusSignal?: number;
  /**
   * Hide the toolbar until the editor is actually focused, instead of
   * showing it all the time. Opt-in (default false, unchanged for the
   * item editor / templates / section-text callers) — for a host with
   * several fields visible at once, like the add-item composer, a toolbar
   * per field regardless of which one you're using adds clutter a
   * dedicated single-field editor doesn't have.
   */
  hideToolbarUntilFocused?: boolean;
  /**
   * Renders a "Generate" action in the toolbar, next to the text tools, for
   * a host that can produce AI content for this field (e.g. the add-item
   * composer's Description and Private note, both backed by the same
   * generate-summary process writing into whichever field was clicked).
   * Omit to leave the toolbar without one — most callers don't have one.
   */
  onGenerate?: () => void;
  generating?: boolean;
  /**
   * Offer a microphone that dictates straight into this field, at the caret.
   * Transcription is on-device only (src/lib/speech/dictation.ts); a browser
   * that cannot do that gets no microphone. While it listens, the toolbar
   * becomes a recording bar (DictationBar).
   *
   * `condense`, when given, adds a "Condense with AI" row under the field after
   * a session ends: it receives the dictated text and a word target and
   * resolves the HTML that replaces what was dictated. That is the one step
   * here that sends anything anywhere, and only on that click.
   */
  dictation?: {
    condense?: (text: string, targetWords: number) => Promise<string>;
  };
  /**
   * Renders a trash-can action next to Generate that clears this field back
   * to empty — a shortcut for select-all-and-delete, for a host that also
   * wants to collapse the field once it's cleared (e.g. the add-item
   * composer's Description/Private note, whose rail pill reappears once the
   * field is emptied out this way). Omit to leave it out.
   */
  onDelete?: () => void;
  /**
   * Label rendered on the toolbar's own row, to its left, instead of above
   * it — lets a host like the add-item composer keep its section header
   * ("Description"/"Private note") and the text-tools group on one row
   * whose height barely moves, so the content below doesn't jump down when
   * the toolbar pops in on focus (hideToolbarUntilFocused). When set, this
   * row renders unconditionally (the label needs to always be visible); only
   * the tools group inside it follows the usual focus/disabled rules.
   */
  headerLabel?: React.ReactNode;
  /**
   * Corner radius of the text-tools tile. Defaults to this component's own
   * 8px; the add-item composer overrides it to 10px so the tile matches
   * every other rounded shape in that dialog (see COMPOSER_FOOTPRINT there).
   * Every other caller — the wizard, the full item editor, Summary Maker,
   * templates — keeps the default, so changing it here only ever affects
   * the composer.
   */
  toolsRadius?: string;
  /**
   * Corner radius on each text-tool button. Defaults to `rounded` (4px); the
   * add-item composer passes `rounded-lg` (10px) to match the sidebar nav.
   */
  toolbarButtonRadiusClass?: string;
  /**
   * Combined with `mergeLabelIntoToolbar`, wraps `headerLabel` and the
   * writing area in one bordered box instead of two — the label+toolbar row
   * becomes the field's own header, divided from the content below by a
   * border rather than floating above it as a separate pill with a gap.
   * `frameless` drops the chrome entirely; without `mergeLabelIntoToolbar`
   * this has no effect on its own. Used by the full item editor's
   * Description and Private Note.
   */
  contentBordered?: boolean;
  /**
   * Rendered at the far right of the `headerLabel` row, after the tools tile.
   * For a host that wants a Save (or similar) on the same line as the field
   * name — putting it inside `headerLabel` would place it before the tools.
   */
  headerTrailing?: React.ReactNode;
  /**
   * Merge `headerLabel` into the same row as the tools — a divider between
   * the label and the first button, instead of the label sitting plain on
   * the surrounding surface next to a separate gray tile. Opt-in: the
   * add-item composer's frameless Description/Private note labels are tuned
   * to sit directly on the modal surface, so only callers that ask for this
   * get the merged look. Paired with `contentBordered`, that merged row
   * becomes the field's attached header instead of a floating pill — see
   * `contentBordered`.
   */
  mergeLabelIntoToolbar?: boolean;
  /**
   * Extra toolbar controls (e.g. attachment upload) passed through to
   * TipTapToolbarButtons — sits after bold/link/table and before fullscreen.
   */
  toolbarExtra?: React.ReactNode;
}

export default function DescriptionEditor({
  value,
  onChange,
  onBlur,
  disabled = false,
  placeholder = "Add a description...",
  minHeight = "9rem",
  collapseToLines,
  frameless = false,
  disableMobileAutoFullscreen = false,
  focusSignal,
  hideToolbarUntilFocused = false,
  onGenerate,
  generating = false,
  dictation,
  onDelete,
  headerLabel,
  toolsRadius = "0.5rem",
  toolbarButtonRadiusClass = "rounded",
  contentBordered = false,
  headerTrailing,
  mergeLabelIntoToolbar = false,
  toolbarExtra,
}: DescriptionEditorProps) {
  const [isFocused, setIsFocused] = useState(false);
  // Reveals the toolbar on hover too, not just focus — lets someone see the
  // tools (and reach for Generate/delete) before clicking into the field.
  const [isHovered, setIsHovered] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // Reading expand — independent of focus. Typing auto-grows while focused;
  // this is the click that lets someone read past the cap without editing.
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [overflowsCap, setOverflowsCap] = useState(false);
  const collapseBoxRef = useRef<HTMLDivElement>(null);
  const preservePageHeightRef = useRef<() => void>(() => {});
  const isMobile = useIsMobile();

  /**
   * Pin the item-editor column to its current height before this field
   * shrinks. "Show less" (and blur, which re-caps the same way) can drop
   * the document below the viewport, and the browser then clamps scroll to
   * 0 — undocking the sticky title. Flooring the column leaves empty space
   * under the last tile instead, so the field's bottom comes up and the
   * page's camera does not move. `data-content-column` is the item editor's
   * centred column; other hosts have no such node and this is a no-op.
   */
  function preservePageHeight() {
    const host = collapseBoxRef.current?.closest("[data-content-column]");
    if (!(host instanceof HTMLElement)) return;
    const current = parseFloat(host.style.minHeight) || 0;
    const next = Math.max(host.offsetHeight, current);
    if (next > current) host.style.minHeight = `${next}px`;
  }
  // Publish the latest closure after commit, not during render.
  useLayoutEffect(() => {
    preservePageHeightRef.current = preservePageHeight;
  });
  // Whether tapping into this field on mobile jumps straight to the
  // fullscreen editor (see onFocus below). When it does, the inline toolbar
  // below is redundant — you'd never actually reach for it, since focus
  // already moved you to the one that lives in the fullscreen dialog — so
  // it's hidden on mobile too everywhere this is true.
  const mobileTapOpensFullscreen = !frameless && !disableMobileAutoFullscreen;
  // Set synchronously inside onUpdate, before the parent's state has a chance
  // to flow back down as a new `value` prop — see the sync effect below.
  const isOwnUpdateRef = useRef(false);
  const savedSelectionRef = useSavedSelectionRef();
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      // Strike stays off — the board-agenda PDF renderer doesn't track it
      // (src/lib/pdf/toc-generator.ts parseInlineRuns), so a struck run would
      // read as ordinary text in the PDF. Italic and Underline used to be off
      // for the same reason and are now on: parseInlineRuns tracks <em>/<i>
      // and <u>, and react-pdf supports textDecoration directly (no font face
      // to register, unlike italic). Bold, italic, underline and their
      // combinations now render the same on the web viewer and in the
      // board-agenda / packet PDFs. Anything added here needs that same round
      // trip first.
      StarterKit.configure({
        strike: false,
        // Clicking a link while writing should place the cursor, not
        // navigate away — the composer isn't a place to browse from.
        link: { openOnClick: false },
      }),
      Underline,
      Placeholder.configure({ placeholder }),
      TableKit.configure({ table: { resizable: false } }),
      DictationExtension,
    ],
    content: value,
    editable: !disabled,
    onUpdate: ({ editor }) => {
      isOwnUpdateRef.current = true;
      onChange(editor.getHTML());
    },
    onFocus: () => {
      setIsFocused(true);
      // On mobile, the iOS/Android keyboard covers roughly half the
      // viewport, and the page's own "scroll the caret into view" behavior
      // drags this field's toolbar (sitting in normal page flow above it)
      // off-screen along with it — there's no way back to Bold/Table/etc.
      // short of dismissing the keyboard. The fullscreen dialog sidesteps
      // this entirely: its toolbar is pinned above an independently
      // scrolling content area, so it can't scroll away. Skipped for a host
      // that's already fullscreen on mobile on its own — see frameless and
      // disableMobileAutoFullscreen above.
      if (isMobile && mobileTapOpensFullscreen) setFullscreen(true);
    },
    onBlur: ({ editor }) => {
      preservePageHeightRef.current();
      setIsFocused(false);
      savedSelectionRef.current = { from: editor.state.selection.from, to: editor.state.selection.to };
    },
  });

  const dict = useEditorDictation(editor, Boolean(dictation) && !disabled);
  const dictating = dict.phase !== "idle";
  const condense = useCondenseDictation(editor, dict, dictation?.condense);

  // Sync editor content when value is changed externally (e.g. accepting a
  // writing suggestion). See rich-text-sync.ts for why it skips our own
  // edits and a destroyed editor.
  useEffect(() => {
    if (editor) syncExternalContent(editor, value, isOwnUpdateRef);
  }, [value, editor]);

  // Fires on mount (editor becomes ready) and on every later bump of
  // focusSignal — covers both "just opened" and "already open, clicked
  // again" without the caller needing to know which case it is.
  useEffect(() => {
    if (editor && !editor.isDestroyed && focusSignal) {
      editor.chain().focus("end").run();
    }
  }, [editor, focusSignal]);

  // Re-focus whenever fullscreen opens — whether the user triggered it by
  // tapping the field on mobile (above) or clicking Maximize — since the
  // dialog mounts a new EditorContent and the editor's own DOM focus doesn't
  // carry over on its own. No position argument: this restores focus at
  // wherever the selection already is (e.g. exactly where a tap landed),
  // rather than jumping the cursor like focusSignal's "end" does above.
  // Paired with onOpenAutoFocus below — without that, Radix moves focus to
  // the dialog shell right after this runs and undoes it.
  useEffect(() => {
    if (fullscreen && editor && !editor.isDestroyed) {
      editor.chain().focus().run();
    }
  }, [fullscreen, editor]);

  // The robot and mic float inside the writing area (bottom right) rather than
  // sitting in the toolbar — they write the field for you, which is a
  // different kind of tool from formatting it. Desktop only: on a phone both
  // stay in the toolbar's More sheet, where a pill over the keyboard can't
  // get in the way. Hidden while dictating, when the toolbar is the
  // recording bar.
  const dictateAction = dictation && dict.available ? dict.start : undefined;
  const showAiPill =
    !disabled && !isMobile && !dictating && Boolean(onGenerate || dictateAction);

  const collapsedCapHeight =
    collapseToLines != null
      ? showAiPill
        ? `calc(${editorBoxHeight(collapseToLines)} + ${AI_PILL_RESERVE})`
        : editorBoxHeight(collapseToLines)
      : null;
  // Never capped while words are arriving or a Condense offer refers to them —
  // the text being talked about has to be on screen.
  const collapsed =
    collapseToLines != null &&
    !isFocused &&
    !readerExpanded &&
    !fullscreen &&
    !dictating &&
    !condense.visible;

  useLayoutEffect(() => {
    if (collapseToLines == null || !editor) return;
    const el = editor.view.dom as HTMLElement;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 16 * EDITOR_LINE_HEIGHT_REM;
      setOverflowsCap(el.scrollHeight > lineHeight * collapseToLines + 2);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapseToLines, editor, value, collapsed, readerExpanded]);

  // `immediatelyRender: false` is required for SSR safety, so useEditor returns
  // null for the first render pass and the real view appears on the second.
  // Returning null there meant this field — and everything below it on the page
  // — occupied no space at all for that pass, then shoved the layout down when
  // the editor arrived. On the item editor that is two of these mounting at
  // once, so the whole form jumped twice.
  //
  // A box of the same height holds the space instead. Deliberately empty rather
  // than a preview of `value`: rendering the stored HTML here would need its own
  // sanitizing and its own copy of the prose styles, and would still be replaced
  // a frame later — the jump is what there is to fix, not the blank moment.
  if (!editor) {
    return (
      <div
        aria-hidden
        className={frameless || contentBordered ? undefined : "rounded-lg overflow-hidden"}
        style={{
          ...(frameless || contentBordered
            ? {}
            : { border: "1px solid var(--border)", background: "var(--surface)" }),
          minHeight,
        }}
      />
    );
  }

  const toolsVisible =
    !disabled && (!hideToolbarUntilFocused || isFocused || isHovered || dictating);

  // The label+toolbar row becomes the field's own attached header — one
  // bordered box instead of a pill floating above a separately-bordered
  // content box. See the `contentBordered` doc comment above.
  const attachedHeader = Boolean(headerLabel) && contentBordered && mergeLabelIntoToolbar;

  // Shared with every other rich-text field in the app — same buttons, same
  // order (src/components/tiptap-toolbar.tsx).
  const toolButtons = dictating ? (
    <DictationBar
      phase={dict.phase as Exclude<typeof dict.phase, "idle">}
      error={dict.error}
      onStop={dict.stop}
      onResume={dict.resume}
      onFinish={dict.finish}
    />
  ) : (
    <TipTapToolbarButtons
      editor={editor}
      savedSelectionRef={savedSelectionRef}
      italicEnabled
      underlineEnabled
      fullscreen={fullscreen}
      onToggleFullscreen={() => setFullscreen((f) => !f)}
      onGenerate={onGenerate}
      generating={generating}
      onDictate={dictateAction}
      aiActionsOutside
      onDelete={onDelete}
      toolbarExtra={toolbarExtra}
      buttonRadiusClass={toolbarButtonRadiusClass}
    />
  );

  const aiPill = showAiPill ? (
    <AiActionsPill
      onGenerate={onGenerate}
      generating={generating}
      onDictate={dictateAction}
      buttonRadiusClass={toolbarButtonRadiusClass}
      className="absolute bottom-2 right-2 z-10 flex transition-opacity"
      style={{
        boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
        opacity: toolsVisible ? 1 : 0,
        pointerEvents: toolsVisible ? "auto" : "none",
      }}
    />
  ) : null;

  // Rendered once, used by both the normal and fullscreen layouts below —
  // never both at once, so there's only ever one live TipTap view, but the
  // rules need to exist regardless of which branch is currently mounted.
  const editorStyles = (
    <style>{`
      /* Was hardcoded to 9rem, silently ignoring the minHeight prop below
         for every caller — this is the one rule that actually governs the
         visible box's minimum height, since min-height doesn't inherit
         from the EditorContent wrapper's own inline style. */
      .description-editor-content .tiptap { outline: none; min-height: var(--description-min-height, 9rem); }
      .description-editor-content .tiptap p.is-editor-empty:first-child::before {
        content: attr(data-placeholder);
        float: left;
        color: var(--text-light);
        pointer-events: none;
        height: 0;
      }
      .description-editor-content .tiptap ul { list-style: disc; padding-left: 1.5rem; margin: 0.25rem 0; }
      .description-editor-content .tiptap ol { list-style: decimal; padding-left: 1.5rem; margin: 0.25rem 0; }
      .description-editor-content .tiptap li { margin: 0.15rem 0; }
      .description-editor-content .tiptap h1 { font-size: 1.5rem; font-weight: 600; margin: 0.5rem 0; }
      .description-editor-content .tiptap h2 { font-size: 1.25rem; font-weight: 600; margin: 0.5rem 0; }
      .description-editor-content .tiptap h3 { font-size: 1.0625rem; font-weight: 600; margin: 0.5rem 0; }
      .description-editor-content .tiptap a { color: var(--primary-600, #2563eb); text-decoration: underline; }
      .description-editor-content .tiptap p { margin: 0 0 0.5rem; }
      .description-editor-content .tiptap p:last-child { margin-bottom: 0; }
      .description-editor-content .tiptap table { border-collapse: collapse; margin: 0.5rem 0; width: 100%; table-layout: fixed; }
      .description-editor-content .tiptap td,
      .description-editor-content .tiptap th { border: 1px solid var(--border); padding: 0.3rem 0.5rem; vertical-align: top; min-width: 3rem; position: relative; }
      .description-editor-content .tiptap th { background: var(--surface-container, #f1f4f6); font-weight: 600; text-align: left; }
      .description-editor-content .tiptap .selectedCell { background: var(--primary-100, #dbeafe); }
      .description-editor-content .tiptap .tableWrapper { overflow-x: auto; }
      .description-editor-bubble button:hover { background: var(--surface-container, #f1f4f6) !important; }
      /* Words from the session in progress, and the tail the engine is still
         revising (a decoration — never saved). */
      .description-editor-content .bd-dictation-live { background: var(--primary-100, #dbeafe); border-radius: 2px; }
      .description-editor-content .bd-dictation-interim { color: var(--text-muted); font-style: italic; }
    `}</style>
  );

  if (fullscreen) {
    return (
      <>
        {editorStyles}
        <Dialog open onOpenChange={(v) => { if (!v) setFullscreen(false); }}>
          {/* The X sits at the dialog's top right (what pr-14 on the header row
              below clears) and leaves fullscreen, same as the toolbar's own
              minimise button. */}
          <DialogContent
            showCloseButton
            // Otherwise Radix moves focus to the dialog shell right after
            // this opens, undoing the re-focus effect above — this dialog
            // opens specifically to keep typing, most often via a tap that
            // already placed the caret, so keeping focus there is the point.
            onOpenAutoFocus={(e) => e.preventDefault()}
            className={cn(FULLSCREEN_FOOTPRINT, "flex flex-col gap-0 p-0")}
          >
            <DialogTitle className="sr-only">
              {typeof headerLabel === "string" ? headerLabel : "Edit content"}
            </DialogTitle>
            <div
              className="flex items-center gap-2 pl-4 pr-14 py-3 flex-wrap shrink-0"
              style={{ borderBottom: "1px solid var(--border)", background: "var(--surface)" }}
            >
              {mergeLabelIntoToolbar ? (
                // Same merged label+toolbar pill as the smaller editor on
                // desktop — left-aligned, not the label-left/tools-pushed-
                // right layout below, which is for the composer's separate
                // (non-merged) look. On mobile the label moves above the
                // pill instead, same split as the non-fullscreen layout.
                <div className="flex w-full min-w-0 flex-col gap-1.5 md:w-auto md:flex-1 md:flex-row md:items-center md:gap-2 md:flex-wrap">
                  <div className="md:hidden">{headerLabel}</div>
                  <div
                    className="flex w-full min-w-0 max-w-full items-start gap-0.5 rounded-lg border border-border-light pl-1.5 pr-1.5 py-1 md:w-auto md:items-center md:pl-3"
                    style={{ background: TOOLBAR_TILE_BACKGROUND, borderRadius: toolsRadius }}
                  >
                    <div className="hidden items-center gap-0.5 md:flex">
                      {headerLabel}
                      <div className="w-px h-4 mx-1.5 shrink-0" style={{ background: "var(--border)" }} />
                    </div>
                    <div className="min-w-0 flex-1">{toolButtons}</div>
                  </div>
                  {headerTrailing && <span className="md:ml-auto">{headerTrailing}</span>}
                </div>
              ) : (
                <>
                  {headerLabel}
                  <div
                    className="w-full min-w-0 max-w-full rounded-lg border border-border-light px-1.5 py-1 md:ml-auto md:w-auto"
                    style={{ background: TOOLBAR_TILE_BACKGROUND }}
                  >
                    {toolButtons}
                  </div>
                </>
              )}
            </div>
            <div className="relative min-h-0 flex-1">
              <div className="h-full overflow-y-auto">
                <EditorContent
                  editor={editor}
                  className="description-editor-content px-6 py-5 leading-relaxed outline-none h-full"
                  style={{
                    fontSize: "1rem",
                    color: "var(--text)",
                    opacity: disabled ? 0.6 : 1,
                    paddingBottom: showAiPill ? `calc(1.25rem + ${AI_PILL_RESERVE})` : undefined,
                  }}
                />
              </div>
              {aiPill}
            </div>
            {condense.row}
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <>
      {editorStyles}
      <div
        className={frameless || contentBordered ? undefined : "rounded-lg overflow-hidden"}
        style={{
          ...(frameless || contentBordered
            ? {}
            : { border: "1px solid var(--border)", background: "var(--surface)" }),
          ...(attachedHeader
            ? { border: "1px solid var(--border)", background: "var(--card)", borderRadius: toolsRadius, overflow: "hidden" }
            : {}),
          "--description-min-height": minHeight,
        } as React.CSSProperties}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {headerLabel ? (
          attachedHeader ? (
            // The label+toolbar row is the field's own header, attached to
            // the top of the same bordered box the writing area sits in —
            // a border-bottom divider stands in for the gap a floating pill
            // would leave above the content. Mobile still splits the label
            // onto its own line above the tools, same reasoning as the
            // merged-pill layout below.
            <div
              className="flex flex-col gap-1.5 px-3 py-2 md:flex-row md:flex-wrap md:items-center md:gap-2 md:py-1.5"
              style={{ borderBottom: "1px solid var(--border)", background: TOOLBAR_TILE_BACKGROUND }}
            >
              <div className="md:hidden">{headerLabel}</div>
              {/* flex-1 down to the toolbar, so its right-hand cluster
                  (AI, dictation, expand — tiptap-toolbar.tsx) reaches the
                  header's right edge. */}
              <div
                className={cn(
                  mobileTapOpensFullscreen ? "hidden md:flex" : "flex",
                  "min-w-0 max-w-full items-center gap-0.5 md:flex-1"
                )}
              >
                <div className="hidden items-center gap-0.5 md:flex">
                  {headerLabel}
                  <div className="w-px h-4 mx-1.5 shrink-0" style={{ background: "var(--border)" }} />
                </div>
                {/* Always mounted, visibility toggled by opacity/pointer-events
                    rather than conditional rendering — see the non-merged
                    branch below for why. */}
                <div
                  className="min-w-0 flex-1 transition-opacity"
                  style={{
                    opacity: toolsVisible ? 1 : 0,
                    pointerEvents: toolsVisible ? "auto" : "none",
                  }}
                >
                  {toolButtons}
                </div>
              </div>
              {headerTrailing && <span className="md:ml-auto">{headerTrailing}</span>}
            </div>
          ) : mergeLabelIntoToolbar ? (
            // Desktop: the label sits inside the same pill as the tools,
            // separated by a divider — one continuous background and corner
            // radius from the label through to the last button. mb-2 matches
            // SectionRule's own margin above the header row, so the gap below
            // the toolbar reads the same as the gap above it.
            //
            // Mobile: the label moves to its own plain row above the pill
            // instead, so it's never competing with the (now four-icon-wide)
            // toolbar for space — see tiptap-mobile-toolbar.tsx for where the
            // rest of the desktop-only buttons resurface on mobile. And when
            // a tap here jumps straight to the fullscreen editor, the pill
            // doesn't render on mobile at all — see mobileTapOpensFullscreen.
            <div className="mb-2 flex flex-col gap-1.5 md:flex-row md:flex-wrap md:items-center md:gap-2">
              <div className="md:hidden">{headerLabel}</div>
              <div
                className={cn(
                  mobileTapOpensFullscreen ? "hidden md:flex" : "flex",
                  "min-w-0 max-w-full items-center gap-0.5 rounded-lg border border-border-light pl-1.5 pr-1.5 py-1 md:pl-3"
                )}
                style={{ background: TOOLBAR_TILE_BACKGROUND, borderRadius: toolsRadius }}
              >
                <div className="hidden items-center gap-0.5 md:flex">
                  {headerLabel}
                  <div className="w-px h-4 mx-1.5 shrink-0" style={{ background: "var(--border)" }} />
                </div>
                {/* Always mounted, visibility toggled by opacity/pointer-events
                    rather than conditional rendering — see the non-merged
                    branch below for why. */}
                <div
                  className="min-w-0 transition-opacity"
                  style={{
                    opacity: toolsVisible ? 1 : 0,
                    pointerEvents: toolsVisible ? "auto" : "none",
                  }}
                >
                  {toolButtons}
                </div>
              </div>
              {headerTrailing && <span className="md:ml-auto">{headerTrailing}</span>}
            </div>
          ) : (
            // Header + tools share one row so the tools group popping in/out on
            // focus doesn't insert/remove a whole row above the content — it
            // just shows or hides a small tile next to a label that's already
            // there. The tools get their own gray, borderless tile so they read
            // as a distinct control cluster next to the plain-text label.
            <div className="mb-1 flex items-center gap-2 flex-wrap">
              {headerLabel}
              {/* Always mounted, visibility toggled by opacity/pointer-events
                  rather than conditional rendering — the tile's own box stays
                  in the layout either way, so revealing it on focus/hover never
                  changes this row's height and never nudges the content below.
                  Hidden outright on mobile when a tap here jumps straight to
                  the fullscreen editor instead — see mobileTapOpensFullscreen. */}
              <div
                className={cn(
                  mobileTapOpensFullscreen ? "hidden md:block" : "block",
                  "min-w-0 max-w-full rounded-lg border border-border-light px-1.5 py-1 transition-opacity"
                )}
                style={{
                  background: TOOLBAR_TILE_BACKGROUND,
                  borderRadius: toolsRadius,
                  opacity: toolsVisible ? 1 : 0,
                  pointerEvents: toolsVisible ? "auto" : "none",
                }}
              >
                {toolButtons}
              </div>
              {headerTrailing && <span className="ml-auto">{headerTrailing}</span>}
            </div>
          )
        ) : (
          toolsVisible && (
            <div
              className={cn(
                mobileTapOpensFullscreen ? "hidden md:block" : "block",
                "min-w-0 max-w-full",
                frameless ? "py-1" : "px-2 py-1.5"
              )}
              style={frameless ? undefined : { borderBottom: "1px solid var(--border)", background: "var(--surface)" }}
            >
              {toolButtons}
            </div>
          )
        )}
        <div
          ref={collapseBoxRef}
          onBlur={onBlur ? () => onBlur(editor.getHTML()) : undefined}
          className={cn(
            contentBordered && !attachedHeader ? "rounded-lg overflow-hidden" : undefined,
            collapseToLines != null && "relative",
          )}
          style={{
            overflowAnchor: "none",
            ...(contentBordered && !attachedHeader
              ? { border: "1px solid var(--border)", background: "var(--card)" }
              : undefined),
          }}
        >
          <div className="relative">
          <EditorContent
            editor={editor}
            className={
              frameless
                ? "description-editor-content py-2 leading-relaxed outline-none"
                : "description-editor-content px-4 py-3 leading-relaxed outline-none"
            }
            style={{
              minHeight,
              maxHeight: collapsed ? collapsedCapHeight ?? undefined : undefined,
              overflow: collapsed ? "hidden" : undefined,
              fontSize: "1rem",
              color: "var(--text)",
              opacity: disabled ? 0.6 : 1,
              paddingBottom: showAiPill
                ? `calc(${frameless ? "0.5rem" : "0.75rem"} + ${AI_PILL_RESERVE})`
                : undefined,
            }}
          />
          {aiPill}
          {collapseToLines != null && overflowsCap && !isFocused && !fullscreen && (
            collapsed ? (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pt-10"
                style={{
                  background: "linear-gradient(to top, var(--card) 40%, transparent)",
                }}
              >
                <button
                  type="button"
                  className="pointer-events-auto mb-1.5 inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-sm font-medium transition-colors hover:bg-black/[0.06]"
                  style={{ color: "var(--text-muted)" }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setReaderExpanded(true)}
                >
                  Show more
                  <ChevronDown className="size-3.5" strokeWidth={2.5} aria-hidden />
                </button>
              </div>
            ) : (
              <div className="flex justify-center">
                <button
                  type="button"
                  className="mb-1.5 inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-sm font-medium transition-colors hover:bg-black/[0.06]"
                  style={{ color: "var(--text-muted)" }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    preservePageHeight();
                    setReaderExpanded(false);
                  }}
                >
                  Show less
                  <ChevronDown className="size-3.5 rotate-180" strokeWidth={2.5} aria-hidden />
                </button>
              </div>
            )
          )}
          </div>
          {condense.row}
        </div>
      </div>
    </>
  );
}
