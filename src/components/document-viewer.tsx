"use client";

import React, { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircleQuestion, Summary } from "lucide-react";
import dynamic from "next/dynamic";
import * as Sentry from "@sentry/nextjs";
import { getFileIcon } from "@/components/file-type-badge";
import { HTML_PASTE_MIME } from "@/lib/types";
import { useRole } from "@/lib/role-context";
import { useDownload } from "@/lib/use-download";
import { isConvertibleOfficeType, OFFICE_PDF_PARAM } from "@/lib/office-preview";
import { VIEWER_TOOLBAR_ICON_CLASS } from "@/components/document-viewer-toolbar";
import DocumentAskPanel, { type AskAvailability } from "@/components/document-ask-panel";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { usePublicConfig } from "@/lib/public-config";
import { canAskDocuments } from "@/lib/permissions";
import { peekAskStatus, readAskStatus } from "@/lib/ask-status-cache";
import type { PdfLoadProgress } from "@/components/pdf-viewer";
import { StallTimer, stallPhase } from "@/lib/load-stall";
import { cn } from "@/lib/utils";
export { FileTypeBadge } from "@/components/file-type-badge";

// Loaded client-only — pdfjs-dist touches browser globals at import time.
const PdfViewer = dynamic(() => import("@/components/pdf-viewer"), { ssr: false });

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"];
/** Per-browser memory of whether the summary panel was left open. */
const SUMMARY_PANEL_KEY = "bd-doc-summary-open";

function readSummaryPref(): boolean {
  try {
    // Only remembered where it is a side panel. On a phone it is a sheet over
    // half the document, so it starts closed on every file.
    if (!window.matchMedia("(min-width: 768px)").matches) return false;
    return window.localStorage.getItem(SUMMARY_PANEL_KEY) === "1";
  } catch {
    return false;
  }
}
function writeSummaryPref(open: boolean) {
  try {
    window.localStorage.setItem(SUMMARY_PANEL_KEY, open ? "1" : "0");
  } catch {
    /* private mode / blocked storage: the panel just won't remember */
  }
}

/** Previous/next across a set of documents (an agenda item's attachments). */
export interface DocumentNavigation {
  /** 0-based position of the open document. */
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}

interface DocumentViewerProps {
  attachmentId: string;
  driveFileId?: string | null;
  fileName: string;
  mimeType: string;
  url?: string;
  isPrivate?: boolean;
  description?: string;
  aiSummary?: string | null;
  summaryEnabled?: boolean;
  fileSize?: number | null;
  onClose?: () => void;
  hideHeader?: boolean;
  /** When true, fills the parent container height instead of using a fixed height */
  fillHeight?: boolean;
  /**
   * Drop the Enlarge button. For a host that already gives the viewer the
   * whole viewport, where enlarging would look identical.
   */
  hideEnlarge?: boolean;
  /**
   * Serve the file from this URL instead of the attachment proxy. Lets
   * non-attachment documents (policy manuals, served by
   * /api/policies/documents/[id]/file) reuse this viewer. Pass a path without
   * a tenant prefix — one is added the same way it is for attachments.
   */
  fileUrl?: string;
  /** 1-based page to open a PDF at. */
  initialPage?: number;
  /** Previous/next document controls in the header. */
  navigation?: DocumentNavigation;
}

/**
 * Keyed on the document so moving to another file (previous/next) starts from
 * clean loading/error/summary state instead of resetting it in an effect.
 */
export default function DocumentViewer(props: DocumentViewerProps) {
  return <DocumentViewerInner key={`${props.attachmentId}:${props.fileUrl ?? ""}`} {...props} />;
}

function DocumentViewerInner({
  attachmentId,
  driveFileId,
  fileName,
  mimeType,
  url,
  isPrivate,
  description,
  aiSummary,
  summaryEnabled = true,
  fileSize,
  onClose,
  hideHeader,
  fillHeight,
  hideEnlarge,
  fileUrl,
  initialPage,
  navigation,
}: DocumentViewerProps) {
  // Google native files (Docs, Sheets, Slides, etc.) are exported as PDF by the proxy route
  const isGoogleNative = mimeType.startsWith("application/vnd.google-apps.");
  // Word/Excel/PowerPoint in Drive: the file route converts them to PDF under
  // the district's credential. Google's own /preview embed loaded as the
  // viewer's Google account, which is not a member of the district's Shared
  // Drive, so it showed "Request access" (src/lib/office-preview.ts).
  const isDriveOffice = !!driveFileId && !fileUrl && isConvertibleOfficeType(mimeType);
  const isPdf = mimeType.includes("pdf") || isGoogleNative || isDriveOffice;
  const isHtmlPaste = mimeType === HTML_PASTE_MIME;
  const isExternalLink = mimeType === "text/html" && !!url;
  const isImage = IMAGE_TYPES.includes(mimeType);
  // Anything else that is neither a PDF nor an image is offered as a download.
  // That includes Drive files of other types: there is no preview of them that
  // does not depend on the viewer's own Drive access.
  const downloadOnly = !isPdf && !isImage && !isExternalLink && !isHtmlPaste;

  const { tenantSlug, role } = useRole();
  const { download } = useDownload();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const fileProxyUrl = fileUrl ? `${prefix}${fileUrl}` : `${prefix}/api/attachments/${attachmentId}/file`;
  // What the viewer loads and prints. Download keeps fileProxyUrl, so an
  // Office file still downloads as the original, not the PDF rendition.
  const proxyUrl = isDriveOffice ? `${fileProxyUrl}?${OFFICE_PDF_PARAM}` : fileProxyUrl;
  const htmlPasteUrl = isHtmlPaste ? `${prefix}/api/attachments/${attachmentId}/render` : null;

  const [loading, setLoading] = useState(!isExternalLink && !downloadOnly);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState(false);
  // A load with no sign of life for a while (src/lib/load-stall.ts). The cover
  // stays up but offers a way out, since it hides the toolbar underneath.
  const [stalled, setStalled] = useState(false);
  // Bumped by "Try again": part of the body's key, so the viewer remounts.
  const [retry, setRetry] = useState(0);
  const stallTimerRef = useRef<StallTimer | null>(null);
  const lastProgressRef = useRef<PdfLoadProgress | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fetchedSummary, setFetchedSummary] = useState<string | null | undefined>(undefined);
  // The side panel's tab, or closed. Summary's open state is remembered per
  // browser; Ask always starts closed. Every mount is dynamic(..., { ssr:
  // false }), so storage is readable here.
  const [panel, setPanel] = useState<"summary" | "ask" | null>(() => (readSummaryPref() ? "summary" : null));
  // Mounted once first opened and kept while the Summary tab shows, so
  // switching tabs does not throw the conversation away.
  const [askMounted, setAskMounted] = useState(false);
  // A cited page to move the PDF to; `seq` re-fires a second click on it.
  const [jumpTo, setJumpTo] = useState<{ page: number; seq: number } | null>(null);
  // Print opens the file in a new window and prints it once that loads. `printing`
  // covers the wait; `printBlocked` is the popup blocker having refused it.
  const [printing, setPrinting] = useState(false);
  const [printBlocked, setPrintBlocked] = useState(false);
  const printTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (printTimerRef.current) clearTimeout(printTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (aiSummary != null || isHtmlPaste || fileUrl || !summaryEnabled) return;
    let cancelled = false;
    fetch(`${prefix}/api/attachments/${attachmentId}/summary`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => !cancelled && setFetchedSummary(data?.aiSummary ?? null))
      .catch(() => !cancelled && setFetchedSummary(null));
    return () => {
      cancelled = true;
    };
  }, [prefix, attachmentId, aiSummary, isHtmlPaste, fileUrl, summaryEnabled]);

  const resolvedSummary = (aiSummary ?? fetchedSummary ?? "").trim() || null;
  const hasSummary = summaryEnabled && !!resolvedSummary;

  // "Ask this document" (beta). The server decides whether the button is
  // drawn: its status check runs every gate (plan, beta grant, district
  // switch, per-person list, access, consent, the AI-content rule). It starts
  // as soon as the viewer opens rather than after the public config arrives —
  // it re-checks everything the config would say — and is skipped only once
  // the config has said no, or for a role or file that can never ask.
  // Answers are kept per file for the page (src/lib/ask-status-cache.ts), so
  // reopening a file or paging back to one draws the button at once.
  const config = usePublicConfig(prefix);
  const askCandidate =
    config?.aiDocumentChatEnabled !== false &&
    canAskDocuments(role) &&
    !fileUrl &&
    mimeType === "application/pdf";
  const [askAvailability, setAskAvailability] = useState<AskAvailability | null>(
    () => peekAskStatus(prefix, attachmentId) ?? null,
  );
  useEffect(() => {
    if (!askCandidate) return;
    let cancelled = false;
    void readAskStatus(prefix, attachmentId).then((status) => {
      if (!cancelled) setAskAvailability(status);
    });
    return () => {
      cancelled = true;
    };
  }, [askCandidate, prefix, attachmentId]);
  const canAsk = askCandidate && askAvailability !== null;

  const panelTab = panel === "summary" && hasSummary ? "summary" : panel === "ask" && canAsk ? "ask" : null;

  function toggleSummary() {
    const next = panelTab === "summary" ? null : "summary";
    writeSummaryPref(next === "summary");
    setPanel(next);
  }

  function toggleAsk() {
    if (panelTab === "ask") {
      setPanel(null);
      return;
    }
    setAskMounted(true);
    setPanel("ask");
  }

  function closePanel() {
    if (panelTab === "summary") writeSummaryPref(false);
    setPanel(null);
  }

  // Escape leaves fullscreen before it reaches the dialog around the viewer.
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // The find box closes itself first.
      if ((e.target as HTMLElement | null)?.closest?.(".bd-pdf-toolbar")) return;
      e.stopImmediatePropagation();
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  function handlePrint() {
    if (printing) return;
    setPrintBlocked(false);
    const win = window.open(proxyUrl);
    if (!win) {
      // The click did open nothing: say so, since there is no other sign.
      setPrintBlocked(true);
      return;
    }
    const done = () => {
      if (printTimerRef.current) clearTimeout(printTimerRef.current);
      printTimerRef.current = null;
      setPrinting(false);
    };
    setPrinting(true);
    // The new window may never fire "load" (closed, or replaced mid-navigation),
    // so the spinner gives up on its own.
    printTimerRef.current = setTimeout(done, 15000);
    win.addEventListener("load", () => {
      done();
      win.print();
    });
  }

  // Through the download shelf (spinner tile, then done or failed) instead of a
  // bare link, so a slow or Drive-proxied file shows something right away. The
  // shelf takes the file name from the response's Content-Disposition.
  function handleDownload() {
    download(fileProxyUrl, {
      label: fileName,
      files: [{ name: fileName, size: fileSize ?? 0 }],
    });
  }

  function handlePdfProgress({ loaded, total }: PdfLoadProgress) {
    lastProgressRef.current = { loaded, total: total ?? fileSize ?? null };
    stallTimerRef.current?.progress();
    setStalled(false);
    const t = total ?? fileSize ?? null;
    if (t && t > 0) setProgress(Math.min(1, Math.max(0.05, loaded / t)));
  }

  // Watches each load attempt until it renders or fails. PDFs re-arm the timer
  // on every progress report; images and HTML pastes have no progress events,
  // so for them it is simply the time since the attempt began.
  useEffect(() => {
    if (!loading || error) return;
    const startedAt = Date.now();
    let reported = false;
    const timer = new StallTimer(() => {
      setStalled(true);
      if (reported) return; // once per attempt, even if it resumes and stalls again
      reported = true;
      const p = lastProgressRef.current;
      // Ids, types and byte counts only: a file name or description can carry
      // a person's name, and Sentry is an outside processor.
      Sentry.captureMessage("[DocumentViewer] load stalled", {
        level: "warning",
        fingerprint: ["document-viewer-load-stalled"],
        tags: {
          viewer: isPdf ? "pdf" : isImage ? "image" : "html",
          stall_phase: isPdf ? stallPhase(p) : "not-tracked",
          // Browser events carry no proxy headers, so the district (a public
          // name) is tagged here rather than by the scrubber.
          ...(tenantSlug ? { district: tenantSlug } : {}),
        },
        extra: {
          // The scrubber drops request headers, the user agent with them, and
          // which browser this is happening in is the point of the report.
          userAgent: navigator.userAgent,
          attachmentId,
          mimeType,
          isDriveFile: !!driveFileId,
          bytesLoaded: p?.loaded ?? null,
          bytesTotal: p?.total ?? null,
          secondsElapsed: Math.round((Date.now() - startedAt) / 1000),
          phase: isPdf ? stallPhase(p) : "not-tracked",
          retryCount: retry,
        },
      });
    });
    stallTimerRef.current = timer;
    timer.start();
    return () => {
      timer.stop();
      stallTimerRef.current = null;
    };
  }, [loading, error, retry, isPdf, isImage, attachmentId, mimeType, driveFileId, tenantSlug]);

  function handleRetry() {
    lastProgressRef.current = null;
    setStalled(false);
    setProgress(null);
    setError(false);
    setLoading(true);
    setRetry((r) => r + 1);
  }

  const { icon, color } = getFileIcon(mimeType);
  const badgeColor = isPrivate ? "var(--private)" : color;
  const badge = isPrivate ? <LockIcon className="w-[18px] h-[18px]" /> : icon;

  if (isExternalLink) {
    return (
      <div
        className="rounded-xl p-5 flex items-center justify-between gap-4"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" style={{ color: "var(--text-muted)" }}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="font-medium truncate" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>{fileName}</p>
            {description && <p className="truncate" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>{description}</p>}
          </div>
        </div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 px-4 py-2 rounded-lg font-medium transition-colors"
          style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
        >
          Open →
        </a>
      </div>
    );
  }

  const fill = fillHeight || fullscreen;

  const pressedTileStyle = { background: "var(--primary-200)", color: "var(--primary-900)" } as const;

  const documentToolbarActions = (
    <>
      {hasSummary && (
        <button
          type="button"
          title="Summary"
          aria-label={`Generated summary of ${fileName}`}
          aria-pressed={panelTab === "summary"}
          onClick={toggleSummary}
          className={cn(CHROME_BUTTON_CLASS, TILE_FOCUS_CLASS)}
          style={panelTab === "summary" ? pressedTileStyle : CHROME_BUTTON_STYLE}
        >
          <Summary className="size-5" strokeWidth={1.75} aria-hidden />
        </button>
      )}
      {canAsk && (
        <button
          type="button"
          title="Ask this document"
          aria-label="Ask this document"
          aria-pressed={panelTab === "ask"}
          onClick={toggleAsk}
          className={cn(CHROME_BUTTON_CLASS, TILE_FOCUS_CLASS, "w-auto gap-2 pl-3 pr-4 text-sm font-semibold")}
          style={panelTab === "ask" ? pressedTileStyle : CHROME_BUTTON_STYLE}
        >
          <MessageCircleQuestion className="size-5" strokeWidth={1.75} aria-hidden />
          Ask
        </button>
      )}
      {isPdf && (
        <HeaderButton label="Print" onClick={handlePrint} busy={printing} className="hidden sm:inline-flex">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0110.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0l.229 2.523a1.125 1.125 0 01-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0021 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 00-1.913-.247M6.34 18H5.25A2.25 2.25 0 013 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 011.913-.247m10.5 0a48.536 48.536 0 00-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18 10.5h.008v.008H18V10.5zm-3 0h.008v.008H15V10.5z" />
        </HeaderButton>
      )}
      {!isHtmlPaste && (
        <HeaderButton label="Download" onClick={handleDownload}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
        </HeaderButton>
      )}
      {!hideEnlarge && (
        <HeaderButton
          label={fullscreen ? "Exit full screen" : "Full screen"}
          onClick={() => setFullscreen((f) => !f)}
        >
          {fullscreen ? (
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
          ) : (
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
          )}
        </HeaderButton>
      )}
      {onClose && (
        <HeaderButton label="Close" onClick={onClose}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </HeaderButton>
      )}
    </>
  );

  function renderBody() {
    if (error || downloadOnly) {
      const message = downloadOnly
        ? driveFileId
          ? "This file can be downloaded. In-browser preview is available for PDFs, images, and Word, Excel, and PowerPoint files."
          : "Word, Excel, and PowerPoint files can be downloaded. In-browser preview is available for PDFs and images, or after files are moved to Google Drive."
        : isPdf
          ? "A preview of this file couldn't be shown. You can still download it."
          : "Preview not available for this file.";
      return (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center" style={{ background: "var(--surface)" }}>
          <FileBadge color={badgeColor} size="lg">{badge}</FileBadge>
          <p className="font-medium" style={{ color: "var(--text)", fontSize: "1rem", wordBreak: "break-word" }}>{fileName}</p>
          <p className="max-w-md" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{message}</p>
          {!isHtmlPaste && (
            <button
              type="button"
              onClick={handleDownload}
              className="mt-1 inline-block px-5 py-2.5 rounded-lg font-medium cursor-pointer"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
            >
              Download
            </button>
          )}
        </div>
      );
    }

    if (isPdf) {
      return (
        <PdfViewer
          key={`${proxyUrl}#${retry}`}
          pdfUrl={proxyUrl}
          initialPage={initialPage}
          onProgress={handlePdfProgress}
          onReady={() => setLoading(false)}
          onError={() => {
            setLoading(false);
            setError(true);
          }}
          jumpTo={jumpTo}
        />
      );
    }

    if (isImage) {
      return (
        <div className="absolute inset-0 overflow-auto flex items-center justify-center p-4" style={{ background: "var(--surface)" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={`${proxyUrl}#${retry}`}
            src={proxyUrl}
            alt={description || fileName}
            className="max-w-full max-h-full object-contain rounded-sm"
            style={{ boxShadow: "0 1px 2px rgba(0,0,0,0.1), 0 4px 14px rgba(0,0,0,0.08)" }}
            onLoad={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setError(true);
            }}
          />
        </div>
      );
    }

    // HTML pastes run in a null-origin sandbox: scripts can execute (so
    // Chart.js / D3 work) but they can't reach window.parent, our cookies, or
    // storage. Combined with the render route's CSP, this isolates the pasted
    // HTML from the rest of the app.
    return (
      <iframe
        key={`${htmlPasteUrl ?? proxyUrl}#${retry}`}
        src={htmlPasteUrl ?? proxyUrl}
        className="absolute inset-0 w-full h-full border-0"
        style={{ background: "white" }}
        onLoad={() => setLoading(false)}
        title={fileName}
        sandbox="allow-scripts"
      />
    );
  }

  return (
    <div
      className={
        fullscreen
          ? "fixed inset-0 z-50 flex flex-col overflow-hidden"
          : fillHeight
            ? "h-full flex flex-col overflow-hidden"
            : "flex flex-col rounded-xl overflow-hidden"
      }
      style={{
        background: "var(--card)",
        border: fill ? "none" : "1px solid var(--border-light)",
        boxShadow: fill ? "none" : "var(--shadow-md)",
      }}
    >
      {!hideHeader && (
        // The editors' header tiles (src/lib/editor-chrome.ts): 48px squares,
        // the same row the agenda and minutes editors wear. A PDF's page, zoom
        // and find controls keep their own slimmer row below, so the file name
        // and description are not squeezed between the two sets. Wraps rather
        // than squeezing on a phone: the actions drop under the name.
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4 shrink-0"
          style={{
            borderBottom: "1px solid var(--border-light)",
            background: isPrivate ? "var(--private-bg)" : "var(--surface)",
          }}
        >
          <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-2 sm:gap-3">
            {navigation && navigation.total > 1 && (
              <div className="flex items-center gap-1 shrink-0" aria-label="Documents for this item" role="group">
                <HeaderButton label="Previous document" onClick={navigation.onPrev} disabled={navigation.index <= 0}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
                </HeaderButton>
                <span className="text-sm font-medium tabular-nums px-1 whitespace-nowrap" style={{ color: "var(--text-muted)" }}>
                  {navigation.index + 1} of {navigation.total}
                </span>
                <HeaderButton
                  label="Next document"
                  onClick={navigation.onNext}
                  disabled={navigation.index >= navigation.total - 1}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </HeaderButton>
                <div className="w-px h-8 ml-1 sm:ml-2" style={{ background: "var(--border)" }} />
              </div>
            )}

            <div className="hidden sm:block">
              <FileBadge color={badgeColor} size="md">{badge}</FileBadge>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <h2
                  className="font-semibold line-clamp-2 break-words"
                  style={{ color: "var(--text)", fontSize: "1.0625rem", lineHeight: 1.3 }}
                  title={fileName}
                >
                  {fileName}
                </h2>
                {isPrivate && (
                  <span
                    className="hidden sm:inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                    style={{ background: "var(--card)", color: "var(--private)", border: "1px solid currentColor" }}
                  >
                    Board only
                  </span>
                )}
              </div>
              {description && (
                <p className="line-clamp-1 mt-0.5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }} title={description}>
                  {description}
                </p>
              )}
            </div>
          </div>

          <div className="ml-auto flex items-center gap-2 shrink-0">{documentToolbarActions}</div>
        </div>
      )}

      <div className="relative flex flex-1 min-h-0" style={fill ? undefined : { height: "640px" }}>
        <div className="relative flex-1 min-w-0 overflow-hidden">
          {renderBody()}
          {printBlocked && (
            <div
              role="alert"
              className="absolute inset-x-3 bottom-3 z-20 flex items-start gap-2 rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
            >
              <span className="flex-1">
                Your browser blocked the print window. Allow pop-ups for this site and try again, or
                download the file and print it.
              </span>
              <button
                type="button"
                onClick={() => setPrintBlocked(false)}
                aria-label="Dismiss"
                className="shrink-0 font-medium underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
          {loading && !error && (
            <LoadingCover
              badge={badge}
              badgeColor={badgeColor}
              fileName={fileName}
              progress={progress}
              stalled={
                stalled
                  ? {
                      onRetry: handleRetry,
                      // An HTML paste only renders inside its sandboxed iframe
                      // (its route refuses a top-level load) and has no file.
                      onDownload: isHtmlPaste ? undefined : handleDownload,
                      openUrl: isHtmlPaste ? undefined : proxyUrl,
                      onClose,
                    }
                  : null
              }
            />
          )}
        </div>

        {panelTab && (
          <aside
            aria-label={panelTab === "ask" ? "Ask this document" : "Summary"}
            className={cn(
              "absolute inset-x-0 bottom-0 rounded-t-2xl shadow-2xl md:static md:max-h-none md:rounded-none md:shadow-none flex flex-col shrink-0 z-10",
              // A conversation needs more of a phone's height than a summary.
              panelTab === "ask" ? "h-[70%] md:h-auto md:w-96 lg:w-[26rem]" : "max-h-[55%] md:w-80 lg:w-96",
            )}
            style={{ background: "var(--card)", borderLeft: "1px solid var(--border-light)", borderTop: "1px solid var(--border-light)" }}
          >
            <div className="flex items-center gap-1 pl-3 pr-2 shrink-0" style={{ borderBottom: "1px solid var(--border-light)" }}>
              {hasSummary && canAsk ? (
                <div role="tablist" aria-label="Side panel" className="flex flex-1 items-end gap-1 self-stretch">
                  <PanelTab selected={panelTab === "summary"} onClick={toggleSummary}>
                    Summary
                  </PanelTab>
                  <PanelTab selected={panelTab === "ask"} onClick={toggleAsk}>
                    Ask <BetaPill />
                  </PanelTab>
                </div>
              ) : (
                <div className="flex flex-1 items-center gap-2 py-2.5 pl-1">
                  {panelTab === "summary" && <SparkleIcon className="w-4 h-4" style={{ color: "var(--primary-600)" }} />}
                  <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: "var(--text)" }}>
                    {panelTab === "ask" ? <>Ask this document <BetaPill /></> : "Summary"}
                  </h3>
                </div>
              )}
              <HeaderButton size="small" label={panelTab === "ask" ? "Hide Ask" : "Hide summary"} onClick={closePanel}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </HeaderButton>
            </div>
            {panelTab === "summary" && (
              <>
                <div
                  className="overflow-y-auto px-4 py-3 flex-1"
                  style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.65, whiteSpace: "pre-wrap" }}
                >
                  {resolvedSummary}
                </div>
                <p className="px-4 py-2 text-xs shrink-0" style={{ color: "var(--text-muted)", borderTop: "1px solid var(--border-light)" }}>
                  Generated automatically. Check it against the document.
                </p>
              </>
            )}
            {askMounted && askAvailability && (
              <div className={cn("flex flex-1 min-h-0 flex-col", panelTab !== "ask" && "hidden")}>
                <DocumentAskPanel
                  prefix={prefix}
                  attachmentId={attachmentId}
                  availability={askAvailability}
                  summaryText={hasSummary ? resolvedSummary : null}
                  onJumpToPage={
                    isPdf && !error
                      ? (page) => setJumpTo((j) => ({ page, seq: (j?.seq ?? 0) + 1 }))
                      : undefined
                  }
                />
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function LoadingCover({
  badge,
  badgeColor,
  fileName,
  progress,
  stalled,
}: {
  badge: React.ReactNode;
  badgeColor: string;
  fileName: string;
  progress: number | null;
  /** Set once the load has stalled: the cover then offers a way out. */
  stalled: {
    onRetry: () => void;
    onDownload?: () => void;
    openUrl?: string;
    onClose?: () => void;
  } | null;
}) {
  return (
    <div
      className={cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center z-[5]",
        !stalled && "pointer-events-none",
      )}
      style={{ background: "var(--surface)" }}
      role="status"
      aria-label={stalled ? undefined : `Loading ${fileName}`}
    >
      <FileBadge color={badgeColor} size="lg">{badge}</FileBadge>
      <p className="font-medium max-w-md" style={{ color: "var(--text)", fontSize: "1rem", wordBreak: "break-word" }}>
        {fileName}
      </p>
      <div className="relative overflow-hidden rounded-full w-56" style={{ height: 4, background: "var(--border-light)" }}>
        {progress !== null ? (
          <div
            className="absolute left-0 top-0 h-full rounded-full"
            style={{ width: `${Math.round(progress * 100)}%`, background: "var(--primary-600)", transition: "width 150ms ease-out" }}
          />
        ) : (
          <div
            className="absolute top-0 h-full rounded-full"
            style={{ width: "40%", background: "var(--primary-600)", animation: "progress-indeterminate 1.5s ease-in-out infinite" }}
          />
        )}
      </div>
      {stalled && (
        <>
          <p className="max-w-md" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>
            This is taking longer than expected.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={stalled.onRetry}
              className="px-4 py-2 rounded-lg font-medium cursor-pointer"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
            >
              Try again
            </button>
            {stalled.onDownload && (
              <button
                type="button"
                onClick={stalled.onDownload}
                className="px-4 py-2 rounded-lg font-medium cursor-pointer"
                style={STALL_SECONDARY_STYLE}
              >
                Download
              </button>
            )}
            {stalled.openUrl && (
              <a
                href={stalled.openUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 rounded-lg font-medium"
                style={STALL_SECONDARY_STYLE}
              >
                Open in new tab
              </a>
            )}
            {stalled.onClose && (
              <button
                type="button"
                onClick={stalled.onClose}
                className="px-4 py-2 rounded-lg font-medium cursor-pointer"
                style={STALL_SECONDARY_STYLE}
              >
                Close
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const STALL_SECONDARY_STYLE: React.CSSProperties = {
  background: "var(--card)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  fontSize: "0.875rem",
};

function FileBadge({ color, size = "sm", children }: { color: string; size?: "sm" | "md" | "lg"; children: React.ReactNode }) {
  const box =
    size === "lg"
      ? "w-14 h-14 rounded-xl text-sm"
      : size === "md"
        ? "w-12 h-12 rounded-lg text-xs"
        : "w-8 h-8 rounded-lg text-[0.6875rem]";
  return (
    <div
      className={`${box} flex items-center justify-center font-bold text-white shrink-0`}
      style={{ background: color }}
      aria-hidden
    >
      {children}
    </div>
  );
}

/** Keyboard focus ring for the chrome tiles, which carry none of their own. */
const TILE_FOCUS_CLASS =
  "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-700)] disabled:cursor-not-allowed disabled:opacity-35";

function HeaderButton({
  label,
  onClick,
  disabled,
  busy,
  size = "tile",
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Swap the icon for a spinner and ignore clicks while work is under way. */
  busy?: boolean;
  /** `tile`: the 48px header square. `small`: inside the side panel. */
  size?: "tile" | "small";
  className?: string;
  children: React.ReactNode;
}) {
  const tile = size === "tile";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-label={label}
      title={label}
      className={cn(
        tile ? cn(CHROME_BUTTON_CLASS, TILE_FOCUS_CLASS) : VIEWER_TOOLBAR_ICON_CLASS,
        busy && "disabled:opacity-70",
        className,
      )}
      style={tile ? CHROME_BUTTON_STYLE : undefined}
    >
      {busy ? (
        <Loader2 className={cn("shrink-0 animate-spin", tile ? "size-5" : "size-4")} aria-hidden />
      ) : (
        <svg
          className={cn("shrink-0", tile ? "size-5" : "size-4")}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          strokeWidth={tile ? 1.75 : 2}
          aria-hidden
        >
          {children}
        </svg>
      )}
    </button>
  );
}

function PanelTab({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={selected ? undefined : onClick}
      className="flex items-center gap-1.5 px-2.5 pt-3 pb-2.5 text-sm cursor-pointer"
      style={{
        color: selected ? "var(--primary-700)" : "var(--text-muted)",
        fontWeight: selected ? 600 : 500,
        borderBottom: `2px solid ${selected ? "var(--primary-700)" : "transparent"}`,
      }}
    >
      {children}
    </button>
  );
}

function BetaPill() {
  return (
    <span
      className="rounded-full px-1.5 py-px text-[10px] font-semibold tracking-wide"
      style={{ background: "var(--primary-100)", color: "var(--primary-700)" }}
    >
      Beta
    </span>
  );
}

function SparkleIcon({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg className={`shrink-0 ${className ?? ""}`} viewBox="0 0 24 24" fill="currentColor" style={style} aria-hidden>
      <path d="M12 3c0 0-.5 4.5-3 7s-7 3-7 3 4.5.5 7 3 3 7 3 7 .5-4.5 3-7 7-3 7-3-4.5-.5-7-3-3-7-3-7z" />
    </svg>
  );
}

function LockIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
    </svg>
  );
}
