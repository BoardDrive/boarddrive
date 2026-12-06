"use client";

import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";

type PdfLib = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsPromise: Promise<PdfLib> | null = null;

/**
 * pdf.js core only — no viewer components. The LEGACY build and the same
 * same-origin worker as the full viewer (src/components/pdf-viewer.tsx), so
 * the two can never load mismatched builds on one page.
 */
function loadPdfjs(): Promise<PdfLib> {
  pdfjsPromise ??= (async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs?b=legacy";
    return pdfjs;
  })();
  return pdfjsPromise;
}

interface FileFirstPageProps {
  /** The auth'd file route, e.g. `/{slug}/api/attachments/{id}/file`. */
  url?: string;
  /**
   * The file itself, still in the browser — the upload dialog draws the page
   * from this before the server has finished with it. Wins over `url`.
   */
  file?: File;
  mimeType: string;
  fileName: string;
  /** Rendered width in CSS pixels; the height follows the page. */
  width?: number;
  /**
   * Called once: with the page count when a page (or image) has been drawn,
   * or null when there is nothing to show but the labelled tile.
   */
  onReady?: (info: { pages: number } | null) => void;
}

function extensionOf(fileName: string): string {
  const ext = fileName.includes(".") ? fileName.split(".").pop() : "";
  return (ext || "file").slice(0, 5).toUpperCase();
}

/**
 * A small first-page preview, for checking a file at a glance without opening
 * it — the publish checklist's Needs Review list and the upload dialog. PDFs
 * draw page 1 into a canvas, images show as themselves, anything else gets a
 * labelled tile. A file that will not render falls back to the tile rather
 * than an error.
 */
export default function FileFirstPage({
  url,
  file,
  mimeType,
  fileName,
  width = 96,
  onReady,
}: FileFirstPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const isPdf = mimeType === "application/pdf";
  const isImage = mimeType?.startsWith("image/") ?? false;

  const readyRef = useRef(onReady);
  useEffect(() => {
    readyRef.current = onReady;
  });
  const reportedRef = useRef(false);
  const report = (info: { pages: number } | null) => {
    if (reportedRef.current) return;
    reportedRef.current = true;
    readyRef.current?.(info);
  };

  // Drawn into the canvas like a PDF page: a local image (from `file`) and
  // every PDF. A server image is a plain <img> below.
  const drawsOnCanvas = isPdf || (isImage && !!file);

  useEffect(() => {
    if (!isPdf && !isImage) report(null);
  }, [isPdf, isImage]);

  useEffect(() => {
    if (!isImage || !file) return;
    let cancelled = false;
    (async () => {
      try {
        const bitmap = await createImageBitmap(file);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const dpr = window.devicePixelRatio || 1;
        const height = Math.round((bitmap.height / bitmap.width) * width);
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        setState("ready");
        report({ pages: 1 });
      } catch (err) {
        if (!cancelled) {
          console.error("[file-first-page] image preview failed:", err);
          setState("failed");
          report(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isImage, file, width]);

  useEffect(() => {
    if (!isPdf || (!file && !url)) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const task = file
          ? pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
          : pdfjs.getDocument({ url: url!, withCredentials: true });
        // Closing mid-load rejects with "Worker was terminated"; expected, not an error.
        destroy = () => void task.destroy().catch(() => {});
        const doc = await task.promise;
        const page = await doc.getPage(1);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const base = page.getViewport({ scale: 1 });
        const dpr = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (width / base.width) * dpr });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        await page.render({ canvas, viewport }).promise;
        if (!cancelled) {
          setState("ready");
          report({ pages: doc.numPages });
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[file-first-page] preview failed:", err);
          setState("failed");
          report(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [isPdf, url, file, width]);

  const frame = {
    width,
    minHeight: Math.round(width * 1.29),
    border: "1px solid var(--border)",
    background: "var(--surface)",
  } as const;

  if (isImage && !file && url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- an auth'd file route, not a static asset
      <img
        src={url}
        alt={`Preview of ${fileName}`}
        className="rounded object-cover object-top"
        style={{ ...frame, height: frame.minHeight }}
        onLoad={() => report({ pages: 1 })}
        onError={() => report(null)}
      />
    );
  }

  if (!drawsOnCanvas || state === "failed") {
    return (
      <div className="flex flex-col items-center justify-center gap-1 rounded" style={frame} aria-label={`${fileName} (no preview)`}>
        <FileText className="size-6" style={{ color: "var(--text-light)" }} aria-hidden />
        <span className="font-semibold" style={{ fontSize: "0.6875rem", color: "var(--text-muted)" }}>
          {extensionOf(fileName)}
        </span>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded" style={frame}>
      {state === "loading" && <div className="absolute inset-0 animate-pulse" style={{ background: "var(--border-light)" }} />}
      <canvas ref={canvasRef} role="img" aria-label={`First page of ${fileName}`} className="block bg-white" />
    </div>
  );
}
