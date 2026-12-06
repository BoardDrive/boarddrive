"use client";

/**
 * Taking the minutes out — PDF, Word, a Google Docs copy and Print — shared by
 * step 2 (the draft editors) and step 3 (the finalized document), so the two
 * offer the same downloads from the same button.
 *
 * The routes decide what is printed: the finalized document once there is
 * one, else the draft rows (`src/lib/minutes/export-source.ts`, and the Word
 * route's own fallback). Callers pass `flush` so what is still in the
 * autosave window is saved before the file is made from the saved copy.
 */

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ExternalLink, Loader2, Printer } from "lucide-react";
import WordIcon from "@/components/word-icon";
import PdfIcon from "@/components/pdf-icon";
import GoogleDriveIcon from "@/components/google-drive-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHROME_BUTTON_STYLE, CHROME_LABELED_CLASS } from "@/lib/editor-chrome";
import { ChromeLabel } from "@/components/chrome-label";
import { cn } from "@/lib/utils";
import { useDownload } from "@/lib/use-download";
import type { MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import { MinutesGoogleSaveToField, useMinutesGoogleSaveTo } from "./minutes-google-save-to";
import { startDriveConnect } from "@/lib/google/drive-access";

/* ------------------------------------------------------------------ */
/*  The downloads                                                      */
/* ------------------------------------------------------------------ */

export function useMinutesDownloads({
  meetingId,
  prefix,
  flush,
  printShortcut = false,
}: {
  meetingId: string;
  prefix: string;
  flush: () => Promise<unknown>;
  /** Ctrl/Cmd+P prints the minutes rather than the app chrome around them. */
  printShortcut?: boolean;
}) {
  const { download } = useDownload();
  const pdfUrl = `${prefix}/api/meetings/${meetingId}/minutes-finalized/pdf`;

  const downloadPdf = async () => {
    await flush();
    download(pdfUrl, { label: "Minutes (PDF)" });
  };

  /**
   * Print the same PDF the download makes, so the page that comes out of the
   * printer is the page the Download button would have saved. It is loaded
   * into a hidden frame and handed to the browser's print dialog; if the
   * browser will not print from a frame, it opens in a tab instead.
   */
  const [printing, setPrinting] = useState(false);
  const printPdf = async () => {
    if (printing) return;
    setPrinting(true);
    try {
      await flush();
      const res = await fetch(pdfUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
      const cleanup = () => {
        frame.remove();
        URL.revokeObjectURL(url);
      };
      frame.onload = () => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
          // The dialog blocks while it is open; give a slow browser a minute
          // before the frame it may still be reading goes away.
          setTimeout(cleanup, 60_000);
        } catch {
          window.open(url, "_blank");
          setTimeout(cleanup, 60_000);
        }
        setPrinting(false);
      };
      frame.src = url;
      document.body.appendChild(frame);
    } catch (err) {
      console.error("[minutes-export] print failed:", err);
      setPrinting(false);
      window.alert("The minutes could not be prepared for printing. Try Download PDF instead.");
    }
  };

  const printRef = useRef(printPdf);
  printRef.current = printPdf;
  useEffect(() => {
    if (!printShortcut) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        void printRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [printShortcut]);

  const downloadWord = async () => {
    await flush();
    download(`${prefix}/api/meetings/${meetingId}/minutes-mode-docx`, { label: "Minutes (doc)" });
  };

  return { downloadPdf, printPdf, printing, downloadWord };
}

/* ------------------------------------------------------------------ */
/*  Download — PDF by default, Word and Google behind the arrow        */
/* ------------------------------------------------------------------ */

/**
 * One control for taking the minutes out. The PDF is what most people want,
 * so it is the button, and it is repeated first in the menu for anyone who
 * opens the arrow looking for it; Word and a Google Docs copy wait there
 * rather than sitting in the row as three icons to tell apart. Print is its
 * own button beside it, not a menu entry.
 */
export function DownloadSplitButton({
  onPdf,
  onPrint,
  printing,
  onWord,
  onGoogle,
  googleLabel = "Copy to Google Docs",
}: {
  onPdf: () => void;
  onPrint: () => void;
  printing: boolean;
  onWord: () => void;
  /** Omitted where Google Docs is the draft's one-way door instead of a copy. */
  onGoogle?: () => void;
  /** The menu entry's wording; "Export to Google" where it is the one-way door. */
  googleLabel?: string;
}) {
  return (
    <div className="inline-flex shrink-0 items-center gap-2">
      <div className="inline-flex h-12 items-stretch rounded-lg" style={CHROME_BUTTON_STYLE}>
        <button
          type="button"
          onClick={onPdf}
          title="Download the minutes as a PDF"
          className="inline-flex items-center gap-2 rounded-l-lg pl-3 pr-3 text-sm font-medium transition-colors hover:bg-black/[0.06]"
        >
          <PdfIcon className="size-5" />
          Download PDF
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More ways to download"
              className="inline-flex w-9 items-center justify-center rounded-r-lg border-l transition-colors hover:bg-black/[0.06]"
              style={{ borderColor: "rgba(0,0,0,0.1)" }}
            >
              <ChevronDown className="size-4" />
            </button>
          </DropdownMenuTrigger>
          {/* The agenda editor's Tools menu: light gray edge, light blue hover. */}
          <DropdownMenuContent align="end" className="w-60 rounded-xl border-border/50 p-1.5">
            <DropdownMenuItem
              onSelect={onPdf}
              className="gap-2.5 rounded-lg px-2 py-2.5 font-medium [&_svg]:size-5"
            >
              <PdfIcon className="size-5" />
              Download PDF
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={onWord}
              className="gap-2.5 rounded-lg px-2 py-2.5 font-medium [&_svg]:size-5"
            >
              <WordIcon className="size-5" />
              Download Word
            </DropdownMenuItem>
            {onGoogle && (
              <DropdownMenuItem
                onSelect={onGoogle}
                className="gap-2.5 rounded-lg px-2 py-2.5 font-medium [&_svg]:size-5"
              >
                <GoogleDriveIcon className="size-5" />
                {googleLabel}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <button
        type="button"
        onClick={onPrint}
        disabled={printing}
        aria-busy={printing}
        title="Print the minutes"
        aria-label="Print"
        className={cn(
          "inline-flex h-12 w-12 items-center justify-center rounded-lg transition-colors hover:bg-black/[0.06] disabled:opacity-60",
          CHROME_LABELED_CLASS
        )}
        style={CHROME_BUTTON_STYLE}
      >
        {printing ? <Loader2 className="size-5 animate-spin" /> : <Printer className="size-5" />}
        <ChromeLabel>Print</ChromeLabel>
      </button>
    </div>
  );
}

/**
 * A copy of the minutes as a Google Doc — the finalized document, or the
 * draft before step 3. Not the draft's one-way door: the minutes here stay
 * the record, and the copy is a snapshot — which is what the dialog has to
 * say, along with where it will land.
 */
export function GoogleCopyDialog({
  open,
  onOpenChange,
  meetingId,
  prefix,
  targets,
  beforeCopy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  prefix: string;
  targets: MinutesGoogleDocTargets;
  /** Save what is still in the autosave window first — the copy is of the saved document. */
  beforeCopy: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const saveTo = useMinutesGoogleSaveTo({ targets, prefix, open });

  const close = () => {
    if (busy || saveTo.pickerShowing) return;
    onOpenChange(false);
    setError(null);
    setLink(null);
  };

  const runCopy = async () => {
    setBusy(true);
    setError(null);
    try {
      await beforeCopy();
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-finalized/google-doc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(saveTo.requestBody()),
      });
      const body = await res.json().catch(() => ({}));
      if (body?.code === "no-google-account") {
        // First use of their own Drive: the connect step, back to this page.
        startDriveConnect(prefix);
        return;
      }
      if (!res.ok || !body?.webViewLink) {
        saveTo.handleErrorCode(body?.code);
        setError(body?.error || "Could not make the Google Doc.");
        return;
      }
      setLink(body.webViewLink as string);
    } catch {
      setError("Could not reach Google. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        modal={!saveTo.pickerShowing}
        onOpenChange={(v) => (v ? onOpenChange(true) : close())}
      >
        <DialogContent
          className="max-w-md p-6 flex flex-col gap-4 max-h-[90vh] overflow-y-auto"
          onInteractOutside={(e) => {
            if (saveTo.pickerShowing) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (saveTo.pickerShowing) e.preventDefault();
          }}
        >
          <DialogTitle className="text-lg font-semibold">
            {link ? "Your Google Doc is ready" : "Copy to Google Docs?"}
          </DialogTitle>
          <DialogDescription className="text-sm text-text-muted">
            {link
              ? "It's a copy of the minutes as they are now. The minutes here are still the record, and changes made in Google don't come back."
              : "This makes a Google Doc copy of the minutes as they are now. The minutes here stay the record, and changes made in the copy don't come back."}
          </DialogDescription>
          {!link && (
            <MinutesGoogleSaveToField
              saveTo={saveTo}
              disabled={busy}
              myDriveNote="It's yours to move and rename. Colleagues can't open it until you share it from Google."
            />
          )}
          {error && <div className="rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger">{error}</div>}
          <div className="flex justify-end gap-2">
            {link ? (
              <>
                <Button variant="outline" onClick={close}>
                  Close
                </Button>
                <Button asChild>
                  <a href={link} target="_blank" rel="noopener noreferrer" onClick={close}>
                    Open in Google Docs <ExternalLink className="size-4" />
                  </a>
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={close} disabled={busy}>
                  Cancel
                </Button>
                <Button onClick={() => void runCopy()} disabled={busy || saveTo.pickerOpening}>
                  {busy ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> Making the copy…
                    </>
                  ) : (
                    "Make a copy"
                  )}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
