"use client";

/**
 * The two halves of "Open in Google", shared by both minutes editors.
 *
 * `MinutesGoogleExportButton` is the door: a chrome button that names the
 * destination, asks for confirmation, and POSTs the export.
 * `MinutesGoogleDocSheet` is what is on the other side of it, where the
 * editable sheet used to be — the read-only preview, plus what a secretary
 * does with an exported Doc from here on: open it, upload the approved copy
 * once the board has approved it, or disconnect.
 *
 * They live together because the thing that makes the feature coherent is that
 * it is ONE-WAY, and for the whole meeting rather than for the person who
 * clicked. The dialog's job is to say so in words before anyone commits — and
 * to say WHERE the document will land, because that decides who else will be
 * able to read it. The sheet's job is to make the consequence legible
 * afterwards, to the exporter and to the colleague who arrives later and finds
 * the draft frozen. Splitting these across the two editors would have produced
 * two wordings of the same promise.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ExternalLink, Lock } from "lucide-react";
import ConfirmDialog from "@/components/confirm-dialog";
import { Input } from "@/components/ui/input";
import GoogleDriveIcon from "@/components/google-drive-icon";
import { ShredderIcon, type ShredderIconHandle } from "@/components/ui/shredder-icon";
import { MinutesApprovalCard } from "./minutes-approval";
import { DownloadSplitButton } from "./minutes-export";
import { MINUTES_STEP3_ALT_ATTR, MINUTES_STEP3_ATTR } from "./minutes-stepper";
import {
  formatExportedAt,
  googleDocExportUrl,
  googleDocPreviewUrl,
  type MinutesGoogleDocExport,
} from "@/lib/minutes/google-doc-export";
import type { MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import { MinutesGoogleSaveToField, useMinutesGoogleSaveTo } from "./minutes-google-save-to";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { startDriveConnect } from "@/lib/google/drive-access";

/**
 * The header's Download / Print once the minutes live in Google Docs. The rows
 * here are a frozen copy, so the files come from Google's own export of the
 * Doc, opened in a new tab under the viewer's Google sign-in: whoever cannot
 * open the Doc gets Google's request-access page rather than a file. Print
 * opens the PDF, which has the browser's print control — a link cannot start a
 * print job itself.
 */
export function MinutesGoogleDocDownloads({ doc }: { doc: MinutesGoogleDocExport }) {
  const open = (format: "pdf" | "docx") =>
    window.open(googleDocExportUrl(doc.driveFileId, format), "_blank", "noopener,noreferrer");
  return (
    <DownloadSplitButton
      onPdf={() => open("pdf")}
      onPrint={() => open("pdf")}
      printing={false}
      onWord={() => open("docx")}
    />
  );
}

export function MinutesGoogleExportButton({
  meetingId,
  prefix,
  targets,
  onExported,
  hideTrigger = false,
  alternate = false,
}: {
  meetingId: string;
  prefix: string;
  /** Where a POST may put it — resolved by the page, chosen in the dialog. */
  targets: MinutesGoogleDocTargets;
  /** Flips the page into read-only mode — see minutes-editor-switch. */
  onExported: (doc: MinutesGoogleDocExport) => void;
  /** Keep the dialog but not the header button: the stepper's step 3 presses it. */
  hideTrigger?: boolean;
  /** The door that is not the district's default: reached from the stepper's menu. */
  alternate?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveTo = useMinutesGoogleSaveTo({ targets, prefix, open: confirming });

  const runExport = async () => {
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-google-doc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(saveTo.requestBody()),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // No Drive grant yet (or one Google has since revoked): the connect
        // step is the fix, and it lands them back on this page.
        if (body?.code === "no-google-account") {
          startDriveConnect(prefix);
          return;
        }
        saveTo.handleErrorCode(body?.code);
        setError(body?.error || "Could not export to Google Docs.");
        return;
      }
      setConfirming(false);
      onExported(body.export as MinutesGoogleDocExport);
    } catch {
      setError("Could not reach Google. Check your connection and try again.");
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label="Open in Google Docs"
        {...{ [alternate ? MINUTES_STEP3_ALT_ATTR : MINUTES_STEP3_ATTR]: "" }}
        title="Open in Google — moves editing to a Google Doc"
        className={hideTrigger ? "hidden" : CHROME_BUTTON_CLASS}
        style={hideTrigger ? undefined : CHROME_BUTTON_STYLE}
        aria-hidden={hideTrigger || undefined}
        tabIndex={hideTrigger ? -1 : undefined}
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        <GoogleDriveIcon className="size-5" />
      </button>

      <ConfirmDialog
        open={confirming}
        onCancel={() => setConfirming(false)}
        title="Move editing to Google Docs?"
        description={
          <>
            These minutes will be copied into a Google Doc, and{" "}
            <strong>editing moves there</strong>.
          </>
        }
        confirmLabel="Move"
        cancelLabel="Cancel"
        /* Default, not "warning". The amber tone is this app's colour for a
           status change that could go wrong, and an export is neither — it
           moves the minutes somewhere better and the district chose to. */
        confirmTone="default"
        confirmDisabled={saveTo.pickerOpening}
        busyLabel="Creating the Google Doc…"
        onConfirm={runExport}
        yieldToPicker={saveTo.pickerShowing}
      >
        {/* Where it lands, before they commit. Not a detail: the meeting
            folder is the district's and follows its Shared Drive roles; a
            folder in their own Drive makes a Doc they own and can file, which
            is shared with the other superusers because the draft here goes
            read-only for everyone. */}
        <MinutesGoogleSaveToField
          saveTo={saveTo}
          myDriveNote="The Doc is yours to move and rename, and it's shared with the district's other superusers so they can edit it too."
        />
        {error && (
          <div className="rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger">
            {error}
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * After an export into the exporter's own Drive: say who could NOT be given
 * access, because the draft here is now read-only for everyone and a colleague
 * left out has nowhere to work. Shown only on the response that made the
 * export (`sharing` is not stored) and only when something needs doing.
 */
function SharingNotice({ doc }: { doc: MinutesGoogleDocExport }) {
  const sharing = doc.sharing;
  if (!sharing) return null;
  const colleaguesFailed = sharing.failed.length > 0;
  const districtFailed = sharing.districtAccess === false;
  if (!colleaguesFailed && !districtFailed) return null;

  return (
    <div
      role="status"
      className="rounded-xl border px-4 py-3 text-sm"
      style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
    >
      <p className="font-semibold">Share this Doc from Google</p>
      {colleaguesFailed && (
        <p className="mt-0.5" style={{ color: "var(--text-muted)" }}>
          It couldn&apos;t be shared with {sharing.failed.join(", ")}. Open it in Google Docs and use{" "}
          <strong>Share</strong> to give {sharing.failed.length === 1 ? "them" : "each of them"} edit access.
        </p>
      )}
      {districtFailed && (
        <p className="mt-0.5" style={{ color: "var(--text-muted)" }}>
          Google refused to share it with BoardDrive&apos;s district account — usually a Workspace rule
          against sharing outside your domain. Everything works while your Google sign-in does; if it lapses,
          Quality Review and the approval PDF can&apos;t read the Doc until you sign in again.
        </p>
      )}
    </div>
  );
}

/** Never collapse past a readable page of minutes on a short window. */
const PREVIEW_MIN_HEIGHT = 384;

/**
 * Size the preview to whatever is left of the viewport below it.
 *
 * It used to be `calc(100vh - 16rem)`, and 16rem was a guess at the chrome
 * above — the page header, plus the card naming the destination, plus the gaps,
 * and it did not count the page's own bottom padding at all. The card also
 * wraps (it holds a sentence, a button and a menu), so the real figure moves
 * with the viewport width. A guess that is a few pixels short puts a page
 * scrollbar beside a document that already has its own; two scrollbars for a
 * sliver of overflow is the tell that the number was invented.
 *
 * So measure instead. The frame's DOCUMENT-relative top is what matters, and
 * it does not move when the frame's own height changes — which is what keeps
 * this from chasing itself. Re-measured when the chrome above it resizes and
 * when the window does; there is nothing else that can move it.
 *
 * `--banner-offset` is deliberately gone from the arithmetic: the impersonation
 * and preview strips sit in normal flow, so a banner has already pushed the
 * measured top down by its own height.
 */
function usePreviewHeight() {
  const chromeRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);

  const measure = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const documentTop = rect.top + window.scrollY;
    // The height goes on the iframe but the measurement is of its bordered
    // wrapper, so the border has to come out or the page overflows by exactly
    // 2px — which is a full scrollbar's worth of consequence for a hairline.
    const borderY = el.offsetHeight - el.clientHeight;
    // Whatever sits below the frame — the page's own `pb-6 md:pb-10`, which is
    // 24px or 40px depending on the breakpoint. Measured rather than named,
    // because a number copied from a Tailwind class in another file is a
    // number that goes stale silently. Both bottoms move together when the
    // frame resizes, so this is stable and cannot drive a feedback loop.
    const below = document.documentElement.getBoundingClientRect().bottom - rect.bottom;
    setHeight(
      Math.max(PREVIEW_MIN_HEIGHT, window.innerHeight - documentTop - borderY - below)
    );
  }, []);

  useLayoutEffect(measure, [measure]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    const chrome = chromeRef.current;
    const observer = chrome ? new ResizeObserver(measure) : null;
    if (chrome && observer) observer.observe(chrome);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [measure]);

  return { chromeRef, frameRef, height };
}

/**
 * The exported Doc, where the editable sheet used to be.
 *
 * The card above the preview is the shared `MinutesApprovalCard`, with
 * "Open in Google Docs" and no upload button. Only the embedded preview is
 * viewer-specific.
 */
export function MinutesGoogleDocSheet({
  doc,
  meetingTitle,
  meetingId,
  meetingDate,
  prefix,
  onDisconnected,
}: {
  doc: MinutesGoogleDocExport;
  meetingTitle: string;
  meetingId: string;
  meetingDate: string;
  prefix: string;
  /** Hand the page back to the editable draft. */
  onDisconnected: () => void;
}) {
  const { chromeRef, frameRef, height } = usePreviewHeight();

  return (
    <div className="space-y-4">
      {/* Only when Drive named this person with a role that cannot write —
          `null` means it could not be established and says nothing. The draft
          here has already gone read-only, so without this the export simply
          looks broken: nowhere left to type, and no clue that the reason is a
          Shared Drive role rather than this app. Nothing is lost, which is why
          this is worded as a next step rather than an error. */}
      {doc.exporterCanEdit === false && (
        <div
          role="status"
          className="rounded-xl border px-4 py-3 text-sm"
          style={{
            borderColor: "var(--danger)",
            background: "var(--danger-bg)",
            color: "var(--danger)",
          }}
        >
          <p className="font-semibold">You have view-only access to this Doc</p>
          <p className="mt-0.5">
            The minutes were exported, but the Shared Drive gives you read-only
            access to the file, so Google won&apos;t let you type in it. Ask
            whoever manages the Shared Drive to make you a Content manager on
            it. The Doc is already there and will open for editing once they
            do — nothing needs re-exporting.
          </p>
        </div>
      )}

      <SharingNotice doc={doc} />

      <div ref={chromeRef}>
        <MinutesApprovalCard
          meetingId={meetingId}
          meetingDate={meetingDate}
          meetingTitle={meetingTitle}
          prefix={prefix}
          hideUpload
          sideButton={
            <OpenInGoogleSplitButton
              doc={doc}
              meetingId={meetingId}
              meetingDate={meetingDate}
              prefix={prefix}
              onDisconnected={onDisconnected}
            />
          }
          intro={
            <div className="min-w-0">
              <p className="font-semibold" style={{ color: "var(--text)" }}>
                Editing was moved to Google Docs
                {doc.exportedByName ? ` by ${doc.exportedByName}` : ""}
                {formatExportedAt(doc.createdAt) ? ` on ${formatExportedAt(doc.createdAt)}` : ""}
              </p>
              <p className="mt-0.5 text-sm text-text-muted">
                {doc.viewable ? (
                  <>
                    Below is a read-only preview of the Doc. Changes made in
                    Google won&apos;t appear here until you reload.
                  </>
                ) : (
                  <>
                    The Doc is in {doc.exportedByName ?? "another administrator"}&apos;s
                    own Google Drive, so it can&apos;t be previewed here — ask them
                    to share it with you.
                  </>
                )}
              </p>
            </div>
          }
        />
      </div>

      {doc.viewable ? (
        /* Exactly the space left below it — see usePreviewHeight. The calc is
            only what is drawn before the first measurement lands. */
        <div
          ref={frameRef}
          className="overflow-hidden rounded-xl border"
          style={{ borderColor: "var(--border)", background: "var(--card)" }}
        >
          <iframe
            src={googleDocPreviewUrl(doc.driveFileId)}
            title={`${meetingTitle} — minutes in Google Docs`}
            className="block w-full border-0"
            style={{
              height:
                height !== null
                  ? `${height}px`
                  : "calc(100vh - 18rem - var(--banner-offset, 0px))",
            }}
          />
        </div>
      ) : (
        <div
          className="mx-auto max-w-2xl rounded-xl border px-5 py-6 text-center"
          style={{ borderColor: "var(--border)", background: "var(--card)" }}
        >
          <Lock className="mx-auto mb-2 size-6" style={{ color: "var(--text-muted)" }} />
          <p className="text-sm text-text-muted">No preview available for this Doc.</p>
        </div>
      )}

    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Open in Google — split button with a Disconnect caret              */
/* ------------------------------------------------------------------ */

/**
 * "Open in Google Docs" as a split button: the main segment opens
 * `doc.webViewLink` in a new tab exactly as the plain button always has; the
 * attached caret opens a one-item dropdown ("Disconnect from Google Docs")
 * behind the same type-to-confirm flow that used to live behind a bare "..."
 * icon. Same menu content, a more legible affordance for what it does.
 */
function OpenInGoogleSplitButton({
  doc,
  meetingId,
  meetingDate,
  prefix,
  onDisconnected,
}: {
  doc: MinutesGoogleDocExport;
  meetingId: string;
  meetingDate: string;
  prefix: string;
  onDisconnected: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const shredderRef = useRef<ShredderIconHandle>(null);

  return (
    <div className="relative flex">
      <a
        href={doc.webViewLink}
        target="_blank"
        rel="noopener noreferrer"
        title="Open in Google Docs"
        className="inline-flex h-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-l-lg px-4 font-semibold transition-all hover:brightness-110 active:scale-[0.98]"
        style={{
          background: "var(--primary-900)",
          color: "#fff",
          border: "1px solid var(--primary-600)",
          fontSize: "0.9375rem",
        }}
      >
        <GoogleDriveIcon className="size-5" />
        Open in Google
        <ExternalLink className="size-4 opacity-80" />
      </a>
      <button
        type="button"
        aria-label="More options for these minutes"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
        className="inline-flex h-12 w-10 shrink-0 items-center justify-center rounded-r-lg border-y border-r transition-all hover:brightness-110 active:scale-[0.98]"
        style={{
          background: "var(--primary-900)",
          color: "#fff",
          borderColor: "var(--primary-600)",
          borderLeft: "1px solid rgba(255,255,255,0.25)",
        }}
      >
        <ChevronDown className="size-4" />
      </button>
      {menuOpen && (
        <>
          {/* Click-away. A menu with one destructive item should not need a
              second click anywhere to dismiss. */}
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setMenuOpen(false)}
          />
          <div
            role="menu"
            className="absolute right-0 top-full z-50 mt-1 w-72 overflow-hidden rounded-lg border shadow-[var(--shadow-md)]"
            style={{ borderColor: "var(--border-light)", background: "var(--card)" }}
          >
            <button
              type="button"
              role="menuitem"
              onMouseEnter={() => shredderRef.current?.startAnimation()}
              onMouseLeave={() => shredderRef.current?.stopAnimation()}
              onClick={() => {
                setMenuOpen(false);
                setConfirming(true);
              }}
              className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm transition-colors hover:bg-surface-warm"
              style={{ color: "var(--danger)" }}
            >
              <ShredderIcon ref={shredderRef} size={18} />
              <span>
                Disconnect from Google Docs
                <span className="mt-0.5 block text-xs font-normal" style={{ color: "var(--text-muted)" }}>
                  Edit these minutes in BoardDrive again
                </span>
              </span>
            </button>
          </div>
        </>
      )}

      <DisconnectConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        doc={doc}
        meetingId={meetingId}
        meetingDate={meetingDate}
        prefix={prefix}
        onDisconnected={onDisconnected}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Disconnect                                                         */
/* ------------------------------------------------------------------ */

/**
 * What the heavier confirmation makes them type.
 *
 * Shaped like the delete-meeting phrase in `meeting-builder-client.tsx`
 * ("delete September 22, 2026") rather than a bare word, and that shape is
 * the point: a generic DISCONNECT can be typed from muscle memory, while a
 * phrase naming the meeting cannot — you have to know which meeting you are
 * about to fork. Compared case-insensitively, as that one is.
 */
function disconnectPhrase(meetingDate: string): string {
  const day = new Date(meetingDate + "T00:00:00").toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  return `disconnect ${day}`;
}

/**
 * Put the minutes back in BoardDrive's hands.
 *
 * Deliberately a fork rather than an undo, and the dialog has to say so: the
 * Doc keeps every word typed into it and stays exactly where it is, while the
 * draft here reverts to the state it was exported in. Somebody who reads
 * "disconnect" as "undo" and had been editing in Google for a week would lose
 * that week — a worse failure than the accidental export this exists to
 * recover from.
 *
 * So how hard it asks is proportional to what it costs. An untouched Doc is
 * the misclick case and loses nothing, so a plain confirm is right and
 * anything more is ritual. An edited one is about to strand real work, and
 * that is where typing the word earns its place. `changedInGoogle === null`
 * means Drive would not say, which counts as edited: an unnecessary warning
 * costs a moment, a missing one costs the work.
 *
 * The optional "Also delete the Google Doc" checkbox is always available,
 * unchecked by default: nothing in the app references the Doc once it is
 * disconnected — the approved minutes are an uploaded file of their own — so
 * there is no "referenced elsewhere" state to check for, and nothing to
 * disable the checkbox over.
 */
function DisconnectConfirmDialog({
  open,
  onOpenChange,
  doc,
  meetingId,
  meetingDate,
  prefix,
  onDisconnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: MinutesGoogleDocExport;
  meetingId: string;
  /** Names the meeting in the typed phrase — see disconnectPhrase. */
  meetingDate: string;
  prefix: string;
  onDisconnected: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [deleteDoc, setDeleteDoc] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The page-load read leaves `changedInGoogle` out (it is a Drive round trip
  // that would hold the whole page's loader), so ask for it here, once per
  // opening. `undefined` = still asking; the button waits, because guessing
  // "unchanged" would offer the plain confirm over edited work.
  const [fetchedChanged, setFetchedChanged] = useState<boolean | null | undefined>(undefined);
  const changed = doc.changedInGoogle !== undefined ? doc.changedInGoogle : fetchedChanged;
  useEffect(() => {
    if (!open || doc.changedInGoogle !== undefined) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-google-doc?changed=1`, {
          cache: "no-store",
        });
        const body = res.ok ? await res.json() : null;
        const value = body?.changedInGoogle;
        if (!cancelled) setFetchedChanged(typeof value === "boolean" ? value : null);
      } catch {
        if (!cancelled) setFetchedChanged(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, doc.changedInGoogle, meetingId, prefix]);
  const checking = changed === undefined;

  // Unknown counts as changed — see the note above.
  const lossy = changed !== false;
  const phrase = disconnectPhrase(meetingDate);
  const ready = !checking && (!lossy || typed.trim().toLowerCase() === phrase.toLowerCase());

  const close = () => {
    onOpenChange(false);
    setTyped("");
    setDeleteDoc(false);
    setError(null);
    // Ask again next time: the Doc can be edited while the dialog is shut.
    setFetchedChanged(undefined);
  };

  const runDisconnect = async () => {
    setError(null);
    try {
      const res = await fetch(
        `${prefix}/api/meetings/${meetingId}/minutes-google-doc${deleteDoc ? "?deleteDoc=1" : ""}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body?.error || "Could not disconnect. Please try again.");
        return;
      }
      const body = await res.json().catch(() => ({}));
      close();
      onDisconnected();
      // Non-blocking — the disconnect itself already succeeded by the time
      // this can even be true.
      if (body?.docDeleteError) {
        console.warn(`[minutes-google-doc] ${body.docDeleteError}`);
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onCancel={close}
      title="Disconnect from Google Docs?"
      tone={lossy ? "destructive" : "primary"}
      description={
        <>
          The draft here becomes editable again, and BoardDrive stops
          pointing at the Google Doc.
          <br />
          <br />
          <strong>The Doc itself is not touched</strong> unless you check the
          box below. It stays in Drive with everything in it — nothing is
          deleted, and anyone with the link keeps it.
          {checking ? (
            <>
              <br />
              <br />
              Checking whether the Doc has been edited since it was exported…
            </>
          ) : lossy ? (
            <>
              <br />
              <br />
              {changed === null ? (
                <>
                  We couldn&apos;t check whether the Doc has been edited since
                  it was exported. If it has,{" "}
                </>
              ) : (
                <>This Doc has been edited since it was exported, and </>
              )}
              <strong>those changes will not come back.</strong> The draft
              here is as it was when you exported — this is a fork, not an
              undo.
            </>
          ) : (
            <>
              <br />
              <br />
              Nothing has been edited in the Doc since it was exported, so
              nothing is lost by disconnecting.
            </>
          )}
          <br />
          <br />
          Exporting again later makes a <em>new</em> Doc; this one stays
          where it is.
        </>
      }
      confirmLabel="Disconnect"
      cancelLabel="Keep it in Google"
      confirmTone={lossy ? "destructive" : "default"}
      confirmDisabled={!ready}
      busyLabel="Disconnecting…"
      onConfirm={runDisconnect}
    >
      {!checking && lossy && (
        <>
          {/* Same shape as Delete Meeting's confirmation, deliberately: one
              type-to-confirm in this app, not two that look different. */}
          <p className="text-sm text-text-secondary">
            Type <strong className="text-destructive">{phrase}</strong> to confirm:
          </p>
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={phrase}
            autoFocus
          />
        </>
      )}

      <label
        className="flex items-start gap-2.5 rounded-lg px-3 py-2.5 cursor-pointer"
        style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
      >
        <input
          type="checkbox"
          checked={deleteDoc}
          onChange={(e) => setDeleteDoc(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <span className="block text-sm font-medium" style={{ color: "var(--danger)" }}>
            Also delete the Google Doc
          </span>
          <span className="mt-0.5 block text-xs text-text-muted">
            Permanently removes the Doc from Drive. This can&apos;t be undone.
          </span>
        </span>
      </label>

      {error && (
        <p className="text-sm" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
