"use client";

/**
 * Finalize — the in-app alternative to "Open in Google" (beta, chosen per
 * district by `minutesFinishIn`).
 *
 * The door is `MinutesFinalizeButton` (minutes-finalize-button.tsx).
 * `MinutesFinalizedEditor` is the other side of it, which replaces
 * all three draft layouts: the agenda PDF's header over ONE editable document,
 * with the larger text toolbar the paper editor uses and the tools the finalized
 * .docx can carry (headings, italic, underline, alignment).
 *
 * Same one-way rule as Google (`finalized-doc.ts`): after the door the fields
 * are frozen for everyone, and "Return to draft" throws the document away
 * rather than trying to merge it back into fields.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { EditorContent, useEditor } from "@tiptap/react";
import { cn } from "@/lib/utils";
import { Printer, Undo2 } from "lucide-react";
import ConfirmDialog from "@/components/confirm-dialog";
import EditorHeader from "@/components/editor-header";
import MeetingDateTile from "@/components/meeting-date-tile";
import MinutesSaveButton from "@/components/minutes-save-button";
import WordIcon from "@/components/word-icon";
import PdfIcon from "@/components/pdf-icon";
import GoogleDriveIcon from "@/components/google-drive-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TipTapToolbarButtons } from "@/components/tiptap-toolbar";
import { useSavedSelectionRef } from "@/components/tiptap-block-type-control";
import { buildEditorExtensions } from "@/components/tiptap-extensions";
import { CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { useRole } from "@/lib/role-context";
import { splitTitle } from "@/lib/agenda-titles";
import { formatExportedAt } from "@/lib/minutes/google-doc-export";
import type { MinutesFinalizedDoc, MinutesLetterhead } from "@/lib/minutes/finalized-doc";
import type { MinutesHeaderDisplay } from "@/lib/minutes/header-image";
import type { MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import type { MinutesMeeting } from "@/lib/db/queries";
import MinutesDrawers from "./minutes-drawers";
import MinutesStepper from "./minutes-stepper";
import { DownloadSplitButton, GoogleCopyDialog, useMinutesDownloads } from "./minutes-export";
import { MinutesApprovalCard } from "./minutes-approval";
import { aiBlockLabels, buildAiBindings } from "./ai-minutes-bindings";
import type { MinutesData } from "./use-minutes-data";
import type { MinutesReviewState } from "./use-minutes-review";

/** Debounce before the document goes up, in ms — the draft fields' figure. */
const SAVE_DEBOUNCE_MS = 700;

type SaveState = "idle" | "saving" | "saved" | "error";

/* ------------------------------------------------------------------ */
/*  The header — the agenda PDF's, drawn on the sheet                  */
/* ------------------------------------------------------------------ */

/** One line of the header, typed over in place — it looks like text, not a form. */
function LetterheadField({
  value,
  onChange,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  className: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // `field-sizing: content` does this where supported; this covers the rest.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      aria-label={label}
      placeholder={label}
      spellCheck
      className={cn("field", className)}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function FinalizedLetterhead({
  letterhead,
  header,
  onChange,
}: {
  letterhead: MinutesLetterhead;
  header: MinutesHeaderDisplay;
  onChange: (next: MinutesLetterhead) => void;
}) {
  const { brandLogo } = useRole();
  // Same source as the PDF and the .docx (`loadMinutesHeader`): the district's
  // minutes header image, else its brand logo, else the deployment's own.
  // Hidden if none loads.
  const [logoFailed, setLogoFailed] = useState(false);
  const logo = header.image || brandLogo || "/logo.png";
  const layout = header.layout;
  const field = (key: keyof MinutesLetterhead, label: string, className: string) => (
    <LetterheadField
      value={letterhead[key]}
      label={label}
      className={className}
      onChange={(value) => onChange({ ...letterhead, [key]: value })}
    />
  );

  return (
    <header
      className={`minutes-final-letterhead layout-${layout}`}
      data-tour="minutes-final-letterhead"
      // The district's title size, in points; globals.css scales it against
      // the body text the way the exports scale it against 11pt.
      style={{ "--minutes-head-pt": header.size } as React.CSSProperties}
    >
      <div className="head">
        {!logoFailed && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" className="logo" onError={() => setLogoFailed(true)} />
        )}
        {/* "image-only": the image is the title block, as in the exports — but
            with no image to show, the lines stay so the header is never blank. */}
        {layout === "image-only" && !logoFailed ? null : (
          <div className="min-w-0 flex-1">
            {field("title", "Title", "title")}
            {field("districtName", "District", "district")}
          </div>
        )}
      </div>
      <div className="rule-dark" />
      {field("dateLine", "Date", "date")}
      {field("timeLine", "Time", "meta")}
      {field("locationLine", "Location", "meta")}
      <div className="rule-soft" />
    </header>
  );
}

/* ------------------------------------------------------------------ */
/*  The editor                                                         */
/* ------------------------------------------------------------------ */

/**
 * Debounced saving of the one document. Holds the latest HTML in a ref so the
 * last edit before leaving the page still goes up (with `keepalive`, which
 * survives the unload).
 */
function useFinalizedSave(meetingId: string, prefix: string, initiallyEdited: boolean) {
  const [state, setState] = useState<SaveState>("idle");
  /** Edited since finalizing — set the moment a change is queued, so the way
   *  back is gone before the save that would make the server refuse it. */
  const [edited, setEdited] = useState(initiallyEdited);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ html?: string; letterhead?: MinutesLetterhead } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const url = `${prefix}/api/meetings/${meetingId}/minutes-finalized`;

  const put = useCallback(
    async (keepalive = false): Promise<boolean> => {
      const changes = pending.current;
      if (changes === null) return true;
      pending.current = null;
      // The edits leave the queue before the request does. If it fails they go
      // back (newer typing winning), or a second click on Save finds nothing
      // to send and reports success.
      const requeue = () => {
        pending.current = { ...changes, ...pending.current };
      };
      try {
        const res = await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes),
          keepalive,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(body?.error || "The document could not be saved.");
          setState("error");
          requeue();
          return false;
        }
        const body = await res.json().catch(() => ({}));
        if (body?.edited === true) setEdited(true);
        setError(null);
        setState("saved");
        setTimeout(() => setState((s) => (s === "saved" ? "idle" : s)), 2000);
        return true;
      } catch {
        setError("Could not reach the server. Your last changes are not saved yet.");
        setState("error");
        requeue();
        return false;
      }
    },
    [url],
  );

  const queue = useCallback(
    (changes: { html?: string; letterhead?: MinutesLetterhead }) => {
      pending.current = { ...pending.current, ...changes };
      setEdited(true);
      setState("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        void put();
      }, SAVE_DEBOUNCE_MS);
    },
    [put],
  );

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    return put();
  }, [put]);

  /** Forget what is waiting — for Return to draft, which deletes the document. */
  const drop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }, []);

  useEffect(() => {
    const onLeave = () => {
      if (pending.current !== null) void put(true);
    };
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      if (timer.current) clearTimeout(timer.current);
      onLeave();
    };
  }, [put]);

  return { state, error, edited, setEdited, queue, flush, drop };
}

/**
 * Find a section heading or an item's lead line in the document — what the
 * Agenda drawer jumps to. The document has no ids (it is free text from here
 * on), so this matches the title the way Finalize printed it, prefix or not.
 */
function findTitleBlock(root: HTMLElement, title: string, kind: "section" | "item"): HTMLElement | null {
  const names = [title.trim(), splitTitle(title).name.trim()].filter(Boolean);
  const blocks = root.querySelectorAll<HTMLElement>("h1, h2, h3, p");
  for (const block of blocks) {
    const text = (block.textContent ?? "").trim();
    for (const name of names) {
      if (kind === "section" ? text === name : text.startsWith(`${name}:`)) return block;
    }
  }
  return null;
}

export default function MinutesFinalizedEditor({
  meeting,
  prefix,
  data,
  review,
  doc,
  letterhead: initialLetterhead,
  header,
  googleDestination,
  onReturnedToDraft,
}: {
  meeting: MinutesMeeting;
  prefix: string;
  /** Read-only here: the AI drawer reads it, nothing writes to the fields. */
  data: MinutesData;
  review: MinutesReviewState | null;
  doc: MinutesFinalizedDoc;
  letterhead: MinutesLetterhead;
  /** The minutes header image and layout the exports use. */
  header: MinutesHeaderDisplay;
  /** Hand the page back to the draft editors after Return to draft. */
  /** Where a Google copy would land — the draft export's own answer. */
  googleDestination: MinutesGoogleDocTargets;
  onReturnedToDraft: () => void;
}) {
  const router = useRouter();
  const agendaHref = `${prefix}/meetings/${meeting.id}/edit`;
  const save = useFinalizedSave(meeting.id, prefix, doc.edited);
  const [letterhead, setLetterhead] = useState(initialLetterhead);
  const changeLetterhead = (next: MinutesLetterhead) => {
    setLetterhead(next);
    save.queue({ letterhead: next });
  };

  const extensions = useMemo(() => buildEditorExtensions("document", "Type the minutes…"), []);
  const savedSelectionRef = useSavedSelectionRef();
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    // The stored HTML is read once. After that the editor is the source and
    // the server only ever receives from it.
    content: doc.html,
    onUpdate: ({ editor }) => save.queue({ html: editor.getHTML() }),
    onBlur: ({ editor }) => {
      savedSelectionRef.current = { from: editor.state.selection.from, to: editor.state.selection.to };
    },
  });

  const { aiNotes, aiNotesLoading, boardMembers, votesLastMemberId, starAssignments } = data;
  const visibleSections = meeting.sections.filter((s) => !s.isPrivate);
  const { entityByBlock } = useMemo(
    () => buildAiBindings(aiNotes, meeting.sections),
    [aiNotes, meeting.sections],
  );
  const aiLabels = useMemo(
    () => aiBlockLabels(entityByBlock, meeting.sections),
    [entityByBlock, meeting.sections],
  );
  const meetingDateLabel = new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const jumpToEntity = useCallback(
    (entityKey: string) => {
      const root = editor?.view.dom as HTMLElement | undefined;
      if (!root) return;
      const [kind, id] = entityKey.split(":");
      const section = meeting.sections.find((s) => s.id === id);
      const item = meeting.sections.flatMap((s) => s.items).find((i) => i.id === id);
      const title = kind === "section" ? section?.title : item?.title;
      if (!title) return;
      const block = findTitleBlock(root, title, kind === "section" ? "section" : "item");
      if (!block) return;
      setActiveKey(entityKey);
      block.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    [editor, meeting.sections],
  );

  const { downloadPdf, printPdf, printing, downloadWord } = useMinutesDownloads({
    meetingId: meeting.id,
    prefix,
    flush: save.flush,
    printShortcut: true,
  });

  const finalizedOn = formatExportedAt(doc.createdAt);
  const [googleOpen, setGoogleOpen] = useState(false);

  return (
    <>
      <MinutesDrawers
        meetingId={meeting.id}
        sections={visibleSections}
        meetingDateLabel={meetingDateLabel}
        aiNotes={aiNotes}
        highlightIdx={null}
        activeKey={activeKey}
        onJump={jumpToEntity}
        aiBlockLabels={aiLabels}
        aiLoaded={!aiNotesLoading}
        voteRoster={{ members: boardMembers, votesLastMemberId, starAssignments }}
        // No fields to follow or write into — the AI tab lists the whole run,
        // read-only with Copy, as it does once minutes are in Google.
        showAllAi
        review={review}
      />

      {/* The meeting player's side panel takes a strip right of the column
          when there is room — see `useSideRoom` in minutes-drawers.tsx. */}
      <div
        data-side-area
        // One eased move to wherever the side panel and the shelf leave room,
        // on the same curve and clock as #main-content's push (globals.css),
        // so the two land together instead of pulling against each other.
        className="transition-[padding] duration-300 ease-[ease] motion-reduce:transition-none"
        style={{ paddingLeft: "var(--minutes-side-inset, 0px)", paddingRight: "var(--minutes-side-reserve, 0px)" }}
      >
      <div data-content-column className="mx-auto max-w-5xl px-4 pb-6 md:px-6 md:pb-10">
        <EditorHeader
          className="mb-6"
          edge={false}
          title="Edit Minutes"
          backLabel="Back to agenda"
          closeLabel="Close minutes editor"
          onLeave={() => router.push(agendaHref)}
          onLeaveIntent={() => router.prefetch(agendaHref)}
          actions={
            <>
              <MeetingDateTile date={meeting.date} meetingTitle={meeting.title} />
              <DownloadSplitButton
                onPdf={() => void downloadPdf()}
                onPrint={() => void printPdf()}
                printing={printing}
                onWord={() => void downloadWord()}
                onGoogle={() => setGoogleOpen(true)}
              />
              {/* Last, so it sits beside the close tile — the same Save as step 1. */}
              <MinutesSaveButton onSave={save.flush} autoStatus={save.state} />
            </>
          }
        />

        {/* Steps 1 and 2 are behind you: no handler, so they are markers only. */}
        <MinutesStepper className="mb-5" current={3} />

        {/* Outside the menu that opens it: the menu unmounts on select, and
            would take the dialog with it. */}
        <GoogleCopyDialog
          open={googleOpen}
          onOpenChange={setGoogleOpen}
          meetingId={meeting.id}
          prefix={prefix}
          targets={googleDestination}
          beforeCopy={save.flush}
        />

        {/* The message tile is for the stretch where "Return to draft" still
            exists; once the document is edited it is just the word processor. */}
        {!save.edited && (
          <MinutesApprovalCard
            className="mb-6"
            meetingId={meeting.id}
            meetingDate={meeting.date}
            meetingTitle={meeting.title}
            prefix={prefix}
            hideUpload
            googleButton={
              // Only until the first edit: after that, going back would throw the
              // work away, and the route refuses it anyway.
              save.edited ? undefined : (
                <ReturnToDraftButton
                  meetingId={meeting.id}
                  prefix={prefix}
                  beforeReturn={save.drop}
                  onReturned={onReturnedToDraft}
                  onRefused={() => save.setEdited(true)}
                />
              )
            }
            intro={
              <div className="min-w-0">
                <p className="font-semibold" style={{ color: "var(--text)" }}>
                  {doc.finalizedByName ?? "Someone"} started finalizing these minutes
                  {finalizedOn ? ` on ${finalizedOn}` : ""}.
                </p>
                <p className="mt-0.5 text-sm text-text-muted">
                  Minutes can be finalized by editing the document below and exporting
                  upon completion.
                </p>
              </div>
            }
          />
        )}

        {/* A word processor's chrome: text menus over the tools the finalized
            .docx renders (see buildEditorExtensions("document")), left-aligned.
            Above the paper, docked beneath the header while it scrolls away. */}
        {editor && (
          <div className="sticky top-[calc(3.5rem+var(--editor-header-h,0px))] z-10 -mx-4 bg-surface px-4 md:top-[var(--editor-header-h,0px)] md:-mx-6 md:px-6">
            <div
              className="overflow-hidden rounded-t-xl border border-b-0"
              style={{ ...CHROME_BUTTON_STYLE, borderColor: "rgba(0,0,0,0.1)" }}
            >
              <FinalizedMenuBar
                editor={editor}
                onPdf={() => void downloadPdf()}
                onPrint={() => void printPdf()}
                onWord={() => void downloadWord()}
                onGoogle={() => setGoogleOpen(true)}
              />
              <div
                className="flex min-w-0 max-w-full items-center gap-0.5 overflow-x-auto border-t py-1.5 pl-1.5 pr-1.5 [&_svg]:size-5"
                style={{ borderColor: "rgba(0,0,0,0.07)" }}
              >
                <TipTapToolbarButtons
                  editor={editor}
                  savedSelectionRef={savedSelectionRef}
                  italicEnabled
                  underlineEnabled
                  alignEnabled
                  indentEnabled
                  linkEnabled={false}
                  pointSizes
                />
              </div>
              <PageRuler />
            </div>
          </div>
        )}

        {save.error && (
          <div className="mb-4 rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger">{save.error}</div>
        )}

        <div className="minutes-paper-canvas">
          <div className="minutes-paper-sheet minutes-final-sheet">
            <FinalizedLetterhead letterhead={letterhead} header={header} onChange={changeLetterhead} />
            <div className="minutes-final-body" onClick={() => editor?.chain().focus().run()}>
              <EditorContent editor={editor} />
            </div>
          </div>
        </div>
      </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Menus and ruler — the word-processor chrome                        */
/* ------------------------------------------------------------------ */

const MENU_TRIGGER_CLASS =
  "rounded-md px-2.5 py-1 text-[13px] font-medium text-text transition-colors hover:bg-black/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-black/[0.09]";
const MENU_ITEM_CLASS = "gap-2.5 rounded-lg px-2 py-2 font-medium [&_svg]:size-4";

type TextEditor = NonNullable<ReturnType<typeof useEditor>>;

/** File and Edit, above the text tools. */
function FinalizedMenuBar({
  editor,
  onPdf,
  onPrint,
  onWord,
  onGoogle,
}: {
  editor: TextEditor;
  onPdf: () => void;
  onPrint: () => void;
  onWord: () => void;
  onGoogle: () => void;
}) {
  // Menus hand focus back to their trigger on close, which would drop the
  // editor's selection before Cut/Copy could read it. Hand it to the editor
  // instead, then run the command once the menu has gone.
  const inEditor = (run: () => void) => () => {
    setTimeout(() => {
      editor.chain().focus().run();
      run();
    }, 0);
  };
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) editor.chain().focus().insertContent(text).run();
    } catch {
      // Clipboard read was refused; the shortcut still works.
    }
  };

  return (
    <div className="flex h-11 items-center gap-0.5 px-1.5" role="menubar" aria-label="Document menus">
      <DropdownMenu>
        <DropdownMenuTrigger className={MENU_TRIGGER_CLASS}>File</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64 rounded-xl border-border/50 p-1.5">
          <DropdownMenuItem onSelect={onPrint} className={MENU_ITEM_CLASS}>
            <Printer className="size-4" />
            Print
            <DropdownMenuShortcut>Ctrl+P</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onPdf} className={MENU_ITEM_CLASS}>
            <PdfIcon className="size-4" />
            Download as PDF
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onWord} className={MENU_ITEM_CLASS}>
            <WordIcon className="size-4" />
            Download as Word document
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onGoogle} className={MENU_ITEM_CLASS}>
            <GoogleDriveIcon className="size-4" />
            Copy to Google Docs
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger className={MENU_TRIGGER_CLASS}>Edit</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-56 rounded-xl border-border/50 p-1.5"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownMenuItem
            disabled={!editor.can().undo()}
            onSelect={inEditor(() => editor.chain().focus().undo().run())}
            className={MENU_ITEM_CLASS}
          >
            Undo
            <DropdownMenuShortcut>Ctrl+Z</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!editor.can().redo()}
            onSelect={inEditor(() => editor.chain().focus().redo().run())}
            className={MENU_ITEM_CLASS}
          >
            Redo
            <DropdownMenuShortcut>Ctrl+Y</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={inEditor(() => document.execCommand("cut"))} className={MENU_ITEM_CLASS}>
            Cut
            <DropdownMenuShortcut>Ctrl+X</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={inEditor(() => document.execCommand("copy"))} className={MENU_ITEM_CLASS}>
            Copy
            <DropdownMenuShortcut>Ctrl+C</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={inEditor(() => void paste())} className={MENU_ITEM_CLASS}>
            Paste
            <DropdownMenuShortcut>Ctrl+V</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={inEditor(() => editor.chain().focus().selectAll().run())}
            className={MENU_ITEM_CLASS}
          >
            Select all
            <DropdownMenuShortcut>Ctrl+A</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Inches across a letter page, drawn over the sheet's own width. */
const RULER_INCHES = [1, 2, 3, 4, 5, 6, 7, 8];

/** Decorative: the sheet is fluid, so the ruler spreads 8.5 inches across it. */
function PageRuler() {
  return (
    <div className="minutes-ruler" aria-hidden="true">
      <div className="minutes-ruler-ticks" />
      {RULER_INCHES.map((n) => (
        <span key={n} className="minutes-ruler-label" style={{ left: `${(n / 8.5) * 100}%` }}>
          {n}
        </span>
      ))}
      <span className="minutes-ruler-marker left" />
      <span className="minutes-ruler-marker right" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Return to draft                                                    */
/* ------------------------------------------------------------------ */

/**
 * The way back to the draft, for a finalize nobody meant yet. Rendered only
 * while the document is unedited, so nothing is lost and a plain confirm is
 * enough.
 */
function ReturnToDraftButton({
  meetingId,
  prefix,
  beforeReturn,
  onReturned,
  onRefused,
}: {
  meetingId: string;
  prefix: string;
  beforeReturn: () => void;
  onReturned: () => void;
  /** The document turned out to be edited (another tab) — hide the way back. */
  onRefused: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setConfirming(false);
    setError(null);
  };

  const runReturn = async () => {
    setError(null);
    beforeReturn();
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-finalized`, {
        method: "DELETE",
      });
      if (res.status === 409) {
        close();
        onRefused();
        return;
      }
      // 404 means someone else already returned it — the page should follow.
      if (!res.ok && res.status !== 404) {
        const body = await res.json().catch(() => ({}));
        setError(body?.error || "Could not return to the draft. Please try again.");
        return;
      }
      close();
      onReturned();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-center font-semibold transition-all hover:brightness-110 active:scale-[0.98]"
        style={{ background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
      >
        <Undo2 className="size-4" />
        Return to draft
      </button>

      <ConfirmDialog
        open={confirming}
        onCancel={close}
        title="Return to the draft?"
        description={
          <>
            Nothing has been changed in this document yet, so the draft comes back
            exactly as it was. You can finalize again when it&apos;s ready.
          </>
        }
        confirmLabel="Return to draft"
        cancelLabel="Cancel"
        busyLabel="Returning…"
        onConfirm={runReturn}
      >
        {error && (
          <p className="text-sm" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
