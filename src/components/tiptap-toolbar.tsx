"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDownFromLine,
  ArrowLeftFromLine,
  ArrowRightFromLine,
  ArrowUpFromLine,
  Bold as BoldIcon,
  Bot,
  Columns3,
  IndentDecrease,
  IndentIncrease,
  Italic as ItalicIcon,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Maximize2,
  Mic,
  PanelTop,
  Redo2,
  Rows3,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { useLinkControl, LinkPopover } from "@/components/tiptap-link-control";
import {
  type BlockType,
  applyBlockType,
  BlockTypeSelect,
  useSavedSelectionRef,
} from "@/components/tiptap-block-type-control";
import { TipTapMobileExtras } from "@/components/tiptap-mobile-toolbar";
import { useIsMobile } from "@/lib/use-is-mobile";

/** The gray toolbar pills sit on — one step up from --surface-container-low so
 *  the pill reads clearly against section headers, item rows, and white cards. */
export const TOOLBAR_TILE_BACKGROUND = "var(--surface-container-highest, #e0e3e5)";

/** 10px — matches sidebar nav links (`rounded-lg` in this project's theme). */
export const TOOLBAR_RADIUS_LG = "0.625rem";

/** Grey pill wrapping a cluster of inline toolbar controls. */
export const TOOLBAR_PILL_CLASS =
  "flex h-8 items-center gap-0.5 shrink-0 px-1.5 rounded-lg border border-border-light";

/** Text or icon button inside a toolbar pill. */
export const TOOLBAR_BTN_CLASS =
  "shrink-0 px-2 py-1 rounded-lg transition-colors hover:bg-black/[0.06]";

export const TOOLBAR_BTN_DANGER_CLASS =
  "shrink-0 px-2 py-1 rounded-lg transition-colors text-destructive/40 hover:bg-black/[0.06] hover:text-destructive";

/**
 * The one text toolbar. Every rich-text field in the app renders this exact
 * button set in this exact order — undo/redo, bold, italic, underline, the
 * two lists, text style, link, table, (generate/delete where a host offers
 * them), fullscreen — so the item editor, the minutes editor and Minutes Mode
 * all read as the same control rather than three toolbars that drifted apart.
 * Hosts supply the container (a bar, or the pill that a field label is merged
 * into); this component supplies the buttons.
 */
interface Props {
  editor: Editor;
  /** Wired into the host editor's `onBlur` — see useSavedSelectionRef. */
  savedSelectionRef: ReturnType<typeof useSavedSelectionRef>;
  /** Omit Bold for a StarterKit config with `bold: false`. */
  boldEnabled?: boolean;
  /**
   * Show an Italic button. Off by default: not every host registers the
   * italic mark on its editor (a StarterKit config with `italic: false`), and
   * this must not be turned on somewhere the mark doesn't exist — the button
   * would be a no-op. toc-generator.ts's parseInlineRuns tracks `<em>`/`<i>`,
   * so a host whose content reaches the board-agenda PDF (DescriptionEditor)
   * gets the mark rendered there too, not just on screen.
   */
  italicEnabled?: boolean;
  /**
   * Show an Underline button. Off by default, same reasoning as
   * italicEnabled: the mark has to be registered on the host's editor first
   * (`@tiptap/extension-underline`), and if that host's content reaches the
   * board-agenda PDF, parseInlineRuns needs to track `<u>` too or the
   * underline would render on screen and silently vanish from the PDF — the
   * exact trap italic was in before this button existed. It does NOT track
   * `<u>` for every host: RichTextEditor's "full" mode (the minutes editor)
   * registers Underline on the editor already but is deliberately kept off
   * this prop, because minutes-mode-docx.ts only carries bold/italic into the
   * exported .docx by product decision (see the style-rule comment at the top
   * of that file) — turning this on there would reintroduce the trap for a
   * surface that was never meant to support it.
   */
  underlineEnabled?: boolean;
  /** Omit heading options from the text-style dropdown (`heading: false`). */
  headingsEnabled?: boolean;
  /** Show the Link button (desktop bar and the mobile selection bubble). On by
   *  default; the minutes editors turn it off — a link means nothing in a
   *  printed set of minutes. */
  linkEnabled?: boolean;
  /** Face the text-style dropdown as a two-size font picker (see BlockTypeSelect). */
  pointSizes?: boolean;
  /**
   * Show left / center / right / justify. Off by default, same reasoning as
   * italicEnabled: the host must register TextAlign, and wherever its content
   * is exported the alignment has to survive the trip — the finalized minutes
   * .docx carries it; the draft minutes .docx does not.
   */
  alignEnabled?: boolean;
  /**
   * Show Increase / Decrease indent. The host must register `Indent`
   * (tiptap-indent.ts), and its export must carry the indent — the finalized
   * minutes .docx and PDF do.
   */
  indentEnabled?: boolean;
  fullscreen?: boolean;
  /**
   * Omit to leave the expand button out entirely — for a host with no
   * fullscreen of its own to expand into. The paper minutes editor is one:
   * its field IS the page, so "expand" has nowhere to go.
   */
  onToggleFullscreen?: () => void;
  /**
   * Renders a "Generate" action next to the text tools, for a host that can
   * produce AI content for this field. Omit to leave the toolbar without one.
   */
  onGenerate?: () => void;
  generating?: boolean;
  /**
   * Renders a microphone action next to Generate, for a host that offers
   * dictation into this field. Sits beside Generate because both are ways of
   * getting words into the field without typing them. DescriptionEditor wires
   * it to on-device dictation at the caret (use-editor-dictation.ts).
   */
  onDictate?: () => void;
  /** Renders a trash-can action that clears the field back to empty. */
  onDelete?: () => void;
  /**
   * Extra controls (e.g. attachment upload). Desktop: after the text tools in
   * the idle bar. Mobile: inside TipTapMobileExtras' More sheet — the idle
   * bar already wraps under pressure, and fullscreen on a phone has no room
   * for four more icons next to bold/lists/More.
   */
  toolbarExtra?: React.ReactNode;
  /**
   * Corner radius on each toolbar button's hover target. Defaults to
   * `rounded` (4px) for the item editor and other legacy surfaces; the
   * add-item composer passes `rounded-lg` (10px) to match the sidebar nav.
   */
  buttonRadiusClass?: string;
  /**
   * The host renders the AI / dictation pill itself (AiActionsPill) — inside
   * the writing area, for DescriptionEditor — so the desktop bar leaves it
   * out. Mobile still reaches both through the More sheet.
   */
  aiActionsOutside?: boolean;
}

export function TipTapToolbarButtons({
  editor,
  savedSelectionRef,
  boldEnabled = true,
  italicEnabled = false,
  underlineEnabled = false,
  headingsEnabled = true,
  linkEnabled = true,
  pointSizes = false,
  alignEnabled = false,
  indentEnabled = false,
  fullscreen = false,
  onToggleFullscreen,
  onGenerate,
  generating = false,
  onDictate,
  onDelete,
  toolbarExtra,
  buttonRadiusClass = "rounded",
  aiActionsOutside = false,
}: Props) {
  const showAiPill = !aiActionsOutside && Boolean(onGenerate || onDictate);
  const isMobile = useIsMobile();
  // Subscribed via useEditorState (not read inline in the JSX below) so the
  // toolbar re-renders on every transaction, not just ones that change the
  // document. Bold toggled with no selection (to mark up text about to be
  // typed) only changes the cursor's stored marks — isActive("bold") would
  // already reflect that correctly, but nothing would tell React to re-render
  // and read it, so the button never highlighted even though the typed text
  // really did come out bold.
  const editorState = useEditorState({
    editor,
    selector: (ctx) => ({
      isBold: ctx.editor?.isActive("bold") ?? false,
      isItalic: ctx.editor?.isActive("italic") ?? false,
      isUnderline: ctx.editor?.isActive("underline") ?? false,
      isBulletList: ctx.editor?.isActive("bulletList") ?? false,
      isOrderedList: ctx.editor?.isActive("orderedList") ?? false,
      isTable: ctx.editor?.isActive("table") ?? false,
      canUndo: ctx.editor?.can().undo() ?? false,
      canRedo: ctx.editor?.can().redo() ?? false,
      isH1: ctx.editor?.isActive("heading", { level: 1 }) ?? false,
      isH2: ctx.editor?.isActive("heading", { level: 2 }) ?? false,
      isH3: ctx.editor?.isActive("heading", { level: 3 }) ?? false,
      align: (["center", "right", "justify"] as const).find((a) =>
        ctx.editor?.isActive({ textAlign: a })
      ) ?? "left",
    }),
  });
  const isBold = editorState?.isBold ?? false;
  const isItalic = editorState?.isItalic ?? false;
  const isUnderline = editorState?.isUnderline ?? false;
  const isBulletList = editorState?.isBulletList ?? false;
  const isOrderedList = editorState?.isOrderedList ?? false;
  const isInTable = editorState?.isTable ?? false;
  const canUndo = editorState?.canUndo ?? false;
  const canRedo = editorState?.canRedo ?? false;
  // Lists are standalone toggles now, so the dropdown reports Paragraph while
  // the cursor sits in one and the list button carries the active state
  // instead — the same split Google Docs makes between its style menu and its
  // list buttons. Reporting "Bullet list" here as well would light up two
  // controls for one piece of state.
  const blockType: BlockType = editorState?.isH1
    ? "h1"
    : editorState?.isH2
    ? "h2"
    : editorState?.isH3
    ? "h3"
    : "paragraph";
  const linkControl = useLinkControl(editor);

  const setBlockType = (type: BlockType) => applyBlockType(editor, savedSelectionRef, type);

  const btn = (
    active: boolean,
    onClick: () => void,
    title: string,
    children: React.ReactNode,
    disabled = false
  ) => (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      className={`shrink-0 px-2 py-1 ${buttonRadiusClass} transition-colors hover:bg-black/[0.06] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed`}
      style={{
        fontSize: "0.875rem",
        background: active ? "var(--primary-100)" : undefined,
        color: active ? "var(--primary-700)" : "var(--text)",
        fontWeight: active ? 600 : 400,
        border: "none",
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      {children}
    </button>
  );

  const blockTypePicker = headingsEnabled && (
    <div className="hidden md:block">
      <BlockTypeSelect
        value={blockType}
        onChange={setBlockType}
        headingsEnabled={headingsEnabled}
        pointSizes={pointSizes}
        triggerClassName={pointSizes ? undefined : `h-7 w-7 shrink-0 justify-center gap-0 border-none bg-transparent p-0 shadow-none hover:bg-black/[0.06] focus:ring-0 data-[state=open]:bg-black/[0.06] [&>svg]:hidden ${buttonRadiusClass}`}
      />
    </div>
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-0.5">
      {/* Mobile wraps onto a second row — horizontal scrollbars are unusable
          on touch. Desktop stays one row (table tools still get their own
          row below) and can scroll if a narrow window runs out of room. */}
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-0.5 md:h-8 md:flex-nowrap md:overflow-x-auto">
      {btn(
        false,
        () => editor.chain().focus().undo().run(),
        "Undo",
        <Undo2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />,
        !canUndo
      )}
      {btn(
        false,
        () => editor.chain().focus().redo().run(),
        "Redo",
        <Redo2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />,
        !canRedo
      )}
      <Divider />
      {/* Bold, Italic, Underline and the two list toggles are all first-class
          buttons on every breakpoint. Lists used to be desktop-only via the
          text-style dropdown, which buried two of the most-reached-for
          controls in the editor behind a menu. Italic and Underline still
          depend on their marks being registered at all — see italicEnabled /
          underlineEnabled. */}
      {boldEnabled &&
        btn(
          isBold,
          () => editor.chain().focus().toggleBold().run(),
          "Bold",
          <BoldIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        )}
      {italicEnabled &&
        btn(
          isItalic,
          () => editor.chain().focus().toggleItalic().run(),
          "Italic",
          <ItalicIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        )}
      {underlineEnabled &&
        btn(
          isUnderline,
          () => editor.chain().focus().toggleUnderline().run(),
          "Underline",
          <UnderlineIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        )}
      {pointSizes && blockTypePicker && (
        <>
          <Divider />
          {blockTypePicker}
          <Divider />
        </>
      )}
      {btn(
        isBulletList,
        () => editor.chain().focus().toggleBulletList().run(),
        "Bulleted list",
        <List className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
      )}
      {btn(
        isOrderedList,
        () => editor.chain().focus().toggleOrderedList().run(),
        "Numbered list",
        <ListOrdered className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
      )}
      {!pointSizes && blockTypePicker}
      {linkEnabled && (
        <div className="hidden md:block">
          <LinkPopover
            control={linkControl}
            trigger={btn(linkControl.isActive, () => {}, "Link", <Link2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />)}
          />
        </div>
      )}
      {alignEnabled && (
        <div className="hidden md:contents">
          <Divider />
          {(
            [
              ["left", "Align left", AlignLeft],
              ["center", "Center", AlignCenter],
              ["right", "Align right", AlignRight],
              ["justify", "Justify", AlignJustify],
            ] as const
          ).map(([value, title, Icon]) => (
            <span key={value} className="contents">
              {btn(
                (editorState?.align ?? "left") === value,
                () => editor.chain().focus().setTextAlign(value).run(),
                title,
                <Icon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
              )}
            </span>
          ))}
        </div>
      )}
      {indentEnabled && (
        <div className="hidden md:contents">
          <Divider />
          {btn(
            false,
            () => editor.commands.outdent(),
            "Decrease indent (Shift+Tab)",
            <IndentDecrease className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
          )}
          {btn(
            false,
            () => editor.commands.indent(),
            "Increase indent (Tab)",
            <IndentIncrease className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
          )}
        </div>
      )}
      <Divider />
      <div className="hidden md:contents">
        {btn(
          isInTable,
          () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
          "Insert table",
          <TableIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        )}
      </div>
      {/* Desktop only — on mobile these live in TipTapMobileExtras' More
          sheet. Mount in exactly one place so FileUpload's hidden input
          isn't duplicated. */}
      {!isMobile && toolbarExtra && (
        <>
          <Divider />
          {toolbarExtra}
        </>
      )}
      <TipTapMobileExtras
        editor={editor}
        savedSelectionRef={savedSelectionRef}
        headingsEnabled={headingsEnabled}
        linkEnabled={linkEnabled}
        pointSizes={pointSizes}
        onGenerate={onGenerate}
        generating={generating}
        onDictate={onDictate}
        onDelete={onDelete}
        toolbarExtra={isMobile ? toolbarExtra : undefined}
      />
      {/* Right end: the AI / voice pill (unless the host draws it in the
          field — aiActionsOutside), then clear and expand. Pushed right by
          md:ml-auto; on a host whose toolbar isn't full width it simply
          follows the text tools. */}
      {(showAiPill || onDelete || (!fullscreen && onToggleFullscreen)) && (
        <div className="flex shrink-0 items-center gap-0.5 md:ml-auto md:pl-2">
          {showAiPill && (
            <AiActionsPill
              className="hidden md:flex"
              onGenerate={onGenerate}
              generating={generating}
              onDictate={onDictate}
              buttonRadiusClass={buttonRadiusClass}
            />
          )}
          {onDelete && (
            <div className="hidden md:contents">
              {showAiPill && <Divider />}
              <button
                type="button"
                title="Delete this content"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onDelete}
                className={`shrink-0 px-2 py-1 ${buttonRadiusClass} transition-colors hover:bg-black/[0.06] hover:text-destructive`}
                style={{
                  fontSize: "0.875rem",
                  color: "var(--text)",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                <Trash2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          )}
          {/* Only when not already fullscreen — the dialog has its own X for
              getting back out, so a second "exit fullscreen" control here would
              just be the same action twice. */}
          {!fullscreen && onToggleFullscreen &&
            btn(
              false,
              onToggleFullscreen,
              "Expand to fullscreen",
              <Maximize2 className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
            )}
        </div>
      )}
      </div>
      {/* Table edit tools on their own row so they don't shove the text tools
          sideways. Desktop only — mobile already reaches these from More. */}
      {isInTable && (
        <div className="hidden h-8 min-w-0 items-center gap-0.5 overflow-x-auto md:flex">
          {btn(false, () => editor.chain().focus().addRowBefore().run(), "Add row above", <ArrowUpFromLine className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().addRowAfter().run(), "Add row below", <ArrowDownFromLine className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().addColumnBefore().run(), "Add column left", <ArrowLeftFromLine className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().addColumnAfter().run(), "Add column right", <ArrowRightFromLine className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />)}
          <Divider />
          {btn(false, () => editor.chain().focus().deleteRow().run(), "Delete row", <Rows3 className="w-3.5 h-3.5" strokeWidth={2} style={{ color: "var(--danger-600, #b91c1c)" }} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().deleteColumn().run(), "Delete column", <Columns3 className="w-3.5 h-3.5" strokeWidth={2} style={{ color: "var(--danger-600, #b91c1c)" }} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().toggleHeaderRow().run(), "Toggle header row", <PanelTop className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />)}
          {btn(false, () => editor.chain().focus().deleteTable().run(), "Delete table", <Trash2 className="w-3.5 h-3.5" strokeWidth={2} style={{ color: "var(--danger-600, #b91c1c)" }} aria-hidden="true" />)}
        </div>
      )}
    </div>
  );
}

function Divider() {
  return <div className="hidden md:block w-px h-4 mx-0.5 shrink-0" style={{ background: "var(--border)" }} />;
}

/**
 * The tools that write a field for you — Generate (robot) and Dictate (mic) —
 * as one white pill, so they read as a different kind of control from the
 * formatting buttons. Rendered at the end of the toolbar, or by a host inside
 * its own writing area (DescriptionEditor, bottom right).
 */
export function AiActionsPill({
  onGenerate,
  generating = false,
  onDictate,
  buttonRadiusClass = "rounded",
  className,
  style,
}: {
  onGenerate?: () => void;
  generating?: boolean;
  onDictate?: () => void;
  buttonRadiusClass?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  if (!onGenerate && !onDictate) return null;
  const buttonClass = `shrink-0 px-2 py-1 ${buttonRadiusClass} transition-colors hover:bg-black/[0.06]`;
  const buttonStyle: React.CSSProperties = {
    fontSize: "0.875rem",
    color: "var(--primary-700)",
    border: "none",
  };
  return (
    <div
      className={`items-center gap-0.5 rounded-lg px-0.5 ${className ?? "flex"}`}
      style={{ background: "var(--card)", border: "1px solid var(--border)", ...style }}
    >
      {onGenerate && (
        <button
          type="button"
          title={generating ? "Generating…" : "Generate with AI from this item's content"}
          aria-label="Generate with AI"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onGenerate}
          disabled={generating}
          className={`${buttonClass} disabled:opacity-60`}
          style={{ ...buttonStyle, cursor: generating ? "default" : "pointer" }}
        >
          {generating ? (
            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} aria-hidden="true" />
          ) : (
            <Bot className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
          )}
        </button>
      )}
      {onDictate && (
        <button
          type="button"
          title="Dictate into this field — your voice stays on this device"
          aria-label="Dictate"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onDictate}
          className={buttonClass}
          style={{ ...buttonStyle, cursor: "pointer" }}
        >
          <Mic className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
