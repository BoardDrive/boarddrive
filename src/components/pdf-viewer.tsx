"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  EventBus as EventBusT,
  PDFFindController as PDFFindControllerT,
  PDFViewer as PDFViewerT,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import { isIosDevice } from "@/lib/is-ios";
import {
  VIEWER_TOOLBAR_ICON_CLASS,
  VIEWER_TOOLBAR_INPUT_CLASS,
  VIEWER_TOOLBAR_SELECT_CLASS,
} from "@/components/document-viewer-toolbar";
import { cn } from "@/lib/utils";

/**
 * The one PDF viewer. Every browser gets the same pdf.js rendering and the
 * same toolbar — the browser's built-in viewer (and its second toolbar inside
 * an iframe) is no longer used anywhere.
 *
 * Built on pdf.js's own viewer components rather than hand-placed canvases:
 * - PDFViewer draws only the pages near the viewport and evicts the rest,
 *   which is what keeps a 400-page manual inside iOS Safari's canvas budget.
 * - It lays a text layer over every page, so text selects, copies, is found by
 *   PDFFindController, and is there for a screen reader.
 * - getDocument streams with HTTP range requests, so page 1 paints before the
 *   whole packet has downloaded.
 */

type PdfLib = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type ViewerLib = typeof import("pdfjs-dist/legacy/web/pdf_viewer.mjs");

let libsPromise: Promise<{ pdfjs: PdfLib; viewer: ViewerLib }> | null = null;

/** pdf_viewer.mjs reads `globalThis.pdfjsLib` at import time, so order matters. */
function loadLibs() {
  libsPromise ??= (async () => {
    // The LEGACY build, here and for the worker (scripts/copy-pdf-worker.mjs).
    // pdf.js's default build calls Promise.withResolvers, URL.parse and
    // Promise.try with no fallback, which browsers from before roughly
    // mid-2024 (and iPads that cannot update past iOS 17) do not have; the
    // legacy build carries its own polyfills. The page, the worker and the
    // viewer components must all come from the same build.
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // Same-origin worker from public/ — copied from pdfjs-dist at install/build
    // time. CDN pdf.js was blocked by CSP (cdnjs is not in script-src).
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs?b=legacy";
    (globalThis as unknown as { pdfjsLib: PdfLib }).pdfjsLib = pdfjs;
    const viewer = await import("pdfjs-dist/legacy/web/pdf_viewer.mjs");
    return { pdfjs, viewer };
  })();
  return libsPromise;
}

const ZOOM_PRESETS: { value: string; label: string }[] = [
  // pdf.js "auto": fit width, but no larger than 125% — a letter page on a
  // wide monitor otherwise renders at near-poster size.
  { value: "auto", label: "Auto" },
  { value: "page-width", label: "Fit width" },
  { value: "page-fit", label: "Fit page" },
  { value: "0.5", label: "50%" },
  { value: "0.75", label: "75%" },
  { value: "1", label: "100%" },
  { value: "1.25", label: "125%" },
  { value: "1.5", label: "150%" },
  { value: "2", label: "200%" },
  { value: "3", label: "300%" },
];

// pdf.js FindState: FOUND 0, NOT_FOUND 1, WRAPPED 2, PENDING 3.
const FIND_NOT_FOUND = 1;

export interface PdfLoadProgress {
  loaded: number;
  total: number | null;
}

/** Mount with `key={pdfUrl}`: state is per document and is not reset in place. */
export default function PdfViewer({
  pdfUrl,
  initialPage,
  onProgress,
  onReady,
  onError,
  jumpTo,
}: {
  pdfUrl: string;
  /** 1-based page to open at. */
  initialPage?: number;
  /**
   * Go to a page after the document is open — a page cited by "Ask this
   * document". `seq` makes a second click on the same page move there again
   * after the reader has scrolled away.
   */
  jumpTo?: { page: number; seq: number } | null;
  onProgress?: (p: PdfLoadProgress) => void;
  /** First page has been laid out; the host can drop its loading cover. */
  onReady?: () => void;
  onError?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerElRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewerT | null>(null);
  const eventBusRef = useRef<EventBusT | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scaleValue, setScaleValue] = useState("auto");
  const [scalePercent, setScalePercent] = useState(100);

  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ current: number; total: number } | null>(null);
  const [notFound, setNotFound] = useState(false);

  // Callbacks are read through refs so a parent re-render never reloads the document.
  const cbRef = useRef({ onProgress, onReady, onError });
  useEffect(() => {
    cbRef.current = { onProgress, onReady, onError };
  });

  useEffect(() => {
    const container = containerRef.current;
    const viewerEl = viewerElRef.current;
    if (!container || !viewerEl || !pdfUrl) return;

    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    let pdfDoc: PDFDocumentProxy | null = null;
    const abort = new AbortController();

    (async () => {
      try {
        const { pdfjs, viewer: lib } = await loadLibs();
        if (cancelled) return;

        const eventBus = new lib.EventBus();
        const linkService = new lib.PDFLinkService({
          eventBus,
          externalLinkTarget: lib.LinkTarget.BLANK,
          externalLinkRel: "noopener noreferrer",
        });
        const findController: PDFFindControllerT = new lib.PDFFindController({
          eventBus,
          linkService,
          updateMatchesCountOnProgress: true,
        });
        const ios = isIosDevice(navigator);
        const viewer = new lib.PDFViewer({
          container,
          viewer: viewerEl,
          eventBus,
          linkService,
          findController,
          // Links work; form fields render as flattened content, not inputs.
          annotationMode: pdfjs.AnnotationMode.ENABLE,
          // iOS Safari kills the tab well before desktop browsers run out of
          // canvas memory. 4M px is ~3x a phone-width letter page at 3x DPR.
          maxCanvasPixels: ios ? 2 ** 22 : 2 ** 25,
          // Disconnects the viewer's resize observer and scroll listener on
          // unmount. Supported at runtime but missing from the bundled types.
          ...({ abortSignal: abort.signal } as object),
        });
        linkService.setViewer(viewer);
        viewerRef.current = viewer;
        eventBusRef.current = eventBus;

        eventBus.on("pagesinit", () => {
          viewer.currentScaleValue = "auto";
          if (initialPage && initialPage >= 1 && initialPage <= viewer.pagesCount) {
            viewer.currentPageNumber = initialPage;
          }
        });
        eventBus.on("pagerendered", function first() {
          eventBus.off("pagerendered", first);
          if (!cancelled) cbRef.current.onReady?.();
        });
        eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
          setPage(pageNumber);
          setPageInput(String(pageNumber));
        });
        eventBus.on(
          "scalechanging",
          ({ scale, presetValue }: { scale: number; presetValue?: string }) => {
            setScalePercent(Math.round(scale * 100));
            setScaleValue(presetValue ?? String(scale));
          },
        );
        const onCount = ({ matchesCount }: { matchesCount: { current: number; total: number } }) =>
          setMatches(matchesCount);
        eventBus.on("updatefindmatchescount", onCount);
        eventBus.on(
          "updatefindcontrolstate",
          ({ state, matchesCount }: { state: number; matchesCount?: { current: number; total: number } }) => {
            setNotFound(state === FIND_NOT_FOUND);
            if (matchesCount) setMatches(matchesCount);
          },
        );

        const open = async (opts: Record<string, unknown>) => {
          loadingTask = pdfjs.getDocument({ url: pdfUrl, ...opts });
          loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) =>
            cbRef.current.onProgress?.({ loaded, total: total > 0 ? total : null });
          return loadingTask.promise;
        };
        try {
          pdfDoc = await open({});
        } catch {
          if (cancelled) return;
          // Some proxies mangle range/stream responses; one whole-file retry.
          pdfDoc = await open({ disableStream: true, disableRange: true, disableAutoFetch: true });
        }
        if (cancelled) {
          void pdfDoc.destroy();
          return;
        }
        viewer.setDocument(pdfDoc);
        linkService.setDocument(pdfDoc, null);
        setNumPages(pdfDoc.numPages);
      } catch (err) {
        if (!cancelled) {
          console.error("[PdfViewer] load failed:", err);
          cbRef.current.onError?.();
        }
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      viewerRef.current = null;
      eventBusRef.current = null;
      try {
        void loadingTask?.destroy();
      } catch {
        /* ignore */
      }
      try {
        void pdfDoc?.destroy();
      } catch {
        /* ignore */
      }
      viewerEl.replaceChildren();
    };
  }, [pdfUrl, initialPage]);

  // A preset zoom (auto / fit width / fit page) is a rule, not a number: when
  // the space changes — the summary panel opens, the window resizes, the phone
  // rotates — apply it again. PDFViewer leaves this to its host application.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const v = viewerRef.current;
        if (!v || !v.pagesCount) return;
        const preset = v.currentScaleValue;
        if (preset === "auto" || preset === "page-width" || preset === "page-fit") {
          v.currentScaleValue = preset;
        }
      });
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  // Ctrl/Cmd + wheel zooms the document instead of the page.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !viewerRef.current) return;
      e.preventDefault();
      if (e.deltaY < 0) viewerRef.current.increaseScale();
      else viewerRef.current.decreaseScale();
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, []);

  const dispatchFind = useCallback(
    (type: "" | "again", findPrevious = false, q = query) => {
      eventBusRef.current?.dispatch("find", {
        source: null,
        type,
        query: q,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious,
        matchDiacritics: false,
      });
    },
    [query],
  );

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setQuery("");
    setMatches(null);
    setNotFound(false);
    dispatchFind("", false, "");
  }, [dispatchFind]);

  // Ctrl/Cmd+F searches the document: the browser's own find only sees the
  // few pages pdf.js currently has rendered.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && numPages > 0) {
        e.preventDefault();
        openFind();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [numPages, openFind]);

  function goToPage(n: number) {
    const v = viewerRef.current;
    if (!v || !numPages) return;
    const clamped = Math.min(Math.max(1, n), numPages);
    v.currentPageNumber = clamped;
    setPageInput(String(clamped));
  }

  // Not on `page`: the reader's own scrolling must not re-trigger a jump.
  const jumpSeq = jumpTo?.seq;
  useEffect(() => {
    if (!jumpTo || !numPages) return;
    goToPage(jumpTo.page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpSeq, numPages]);

  function rotate() {
    const v = viewerRef.current;
    if (!v) return;
    // Keep the reader on the page they were reading; a preset zoom re-fits itself.
    const current = v.currentPageNumber;
    v.pagesRotation = (v.pagesRotation + 90) % 360;
    v.currentPageNumber = current;
  }

  function setZoom(value: string) {
    if (viewerRef.current) viewerRef.current.currentScaleValue = value;
  }

  const ready = numPages > 0;
  const presetListed = ZOOM_PRESETS.some((p) => p.value === scaleValue);

  return (
    <div className="absolute inset-0 flex flex-col" style={{ background: "var(--surface)" }}>
      <div
        role="toolbar"
        aria-label="Document controls"
        className="bd-pdf-toolbar flex w-full min-w-0 items-center justify-center gap-2 px-2 py-1.5 shrink-0"
        style={{ borderBottom: "1px solid var(--border-light)", background: "var(--card)" }}
      >
        {/* The document's own header (name, Ask, download, close) is the
            host's row above this one; this row is the PDF's controls only. */}
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
        {/* Pages */}
        <div className="flex shrink-0 items-center gap-0.5">
          <ToolButton label="Previous page" onClick={() => goToPage(page - 1)} disabled={!ready || page <= 1}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
          </ToolButton>
          <ToolButton label="Next page" onClick={() => goToPage(page + 1)} disabled={!ready || page >= numPages}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
          </ToolButton>
          <form
            className="flex items-center gap-1.5 ml-1 text-sm tabular-nums"
            style={{ color: "var(--text-muted)" }}
            onSubmit={(e) => {
              e.preventDefault();
              const n = parseInt(pageInput, 10);
              if (Number.isFinite(n)) goToPage(n);
              else setPageInput(String(page));
            }}
          >
            <input
              aria-label="Page number"
              inputMode="numeric"
              value={pageInput}
              disabled={!ready}
              onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ""))}
              onFocus={(e) => e.target.select()}
              onBlur={() => setPageInput(String(page))}
              className={cn(VIEWER_TOOLBAR_INPUT_CLASS, "w-10 text-center tabular-nums")}
            />
            <span aria-live="polite">of {ready ? numPages : "–"}</span>
          </form>
        </div>

        <Divider />

        {/* Zoom. On a phone the menu alone: its steps cover what −/+ do, and
            the row has to leave room for rotate and search. */}
        <div className="flex shrink-0 items-center gap-0.5">
          <ToolButton label="Zoom out" onClick={() => viewerRef.current?.decreaseScale()} disabled={!ready} className="hidden sm:inline-flex">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14" />
          </ToolButton>
          <select
            aria-label="Zoom"
            value={presetListed ? scaleValue : "custom"}
            disabled={!ready}
            onChange={(e) => setZoom(e.target.value)}
            className={VIEWER_TOOLBAR_SELECT_CLASS}
          >
            {!presetListed && <option value="custom">{scalePercent}%</option>}
            {ZOOM_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <ToolButton label="Zoom in" onClick={() => viewerRef.current?.increaseScale()} disabled={!ready} className="hidden sm:inline-flex">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
          </ToolButton>
        </div>

        {/* Rotate. Turns every page, as the browsers' own viewers do — enough
            for the sideways scan in a packet; pdf.js has no per-page rotation.
            Dropped below 360px wide, where it pushed find off the screen. */}
        <ToolButton label="Rotate" onClick={rotate} disabled={!ready} className="shrink-0 max-[359px]:hidden">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5" />
        </ToolButton>

        <Divider />

        {/* Find */}
        {findOpen ? (
          <div className="flex shrink-0 items-center gap-1">
            <div className="relative">
              <input
                ref={findInputRef}
                type="search"
                aria-label="Find in document"
                placeholder="Find in document"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  dispatchFind("", false, e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    dispatchFind("again", e.shiftKey);
                  } else if (e.key === "Escape") {
                    // Close the search, not the dialog around the viewer.
                    e.preventDefault();
                    e.nativeEvent.stopImmediatePropagation();
                    closeFind();
                  }
                }}
                className={cn(
                  VIEWER_TOOLBAR_INPUT_CLASS,
                  "w-40 sm:w-56 pl-2.5 pr-16",
                  notFound && query && "border-[var(--danger)] focus-visible:ring-[var(--danger)]/25",
                )}
              />
              <span
                aria-live="polite"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs tabular-nums pointer-events-none"
                style={{ color: notFound && query ? "var(--danger)" : "var(--text-muted)" }}
              >
                {query
                  ? notFound
                    ? "No match"
                    : matches && matches.total > 0
                      ? `${matches.current} of ${matches.total}`
                      : ""
                  : ""}
              </span>
            </div>
            <ToolButton label="Previous match" onClick={() => dispatchFind("again", true)} disabled={!query}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
            </ToolButton>
            <ToolButton label="Next match" onClick={() => dispatchFind("again", false)} disabled={!query}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
            </ToolButton>
            <ToolButton label="Close search" onClick={closeFind}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </ToolButton>
          </div>
        ) : (
          <ToolButton label="Find in document (Ctrl+F)" onClick={openFind} disabled={!ready} className="shrink-0">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"
            />
          </ToolButton>
        )}

        </div>
      </div>

      {/* pdf.js requires an absolutely positioned scroll container. */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={containerRef}
          tabIndex={0}
          aria-label="Document"
          className="bd-pdf-scroll absolute inset-0 overflow-auto outline-none"
        >
          <div ref={viewerElRef} className="pdfViewer" />
        </div>
      </div>
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(VIEWER_TOOLBAR_ICON_CLASS, className)}
    >
      <svg className="size-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
        {children}
      </svg>
    </button>
  );
}

/** Hidden on a phone: the row's gaps separate the groups well enough, and its
 *  margins are what pushed find off the edge of a 320px screen. */
function Divider() {
  return <div className="hidden sm:block w-px h-6 shrink-0 mx-2 self-center" style={{ background: "var(--border)" }} aria-hidden />;
}
