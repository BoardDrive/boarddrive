"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import FileFirstPage from "@/components/file-first-page";
import { useIsMobile } from "@/lib/use-is-mobile";
import { cn } from "@/lib/utils";

/**
 * The first-page column shared by the attachment dialogs — Review Attachment
 * (on upload) and Edit Attachment — so the two cannot drift.
 *
 * The page is drawn from the local file when there is one (an upload still in
 * the browser), otherwise from the saved file's route. The column is mounted
 * hidden so the page can render, and `wide` turns true only once a page has
 * actually been drawn: the host widens its dialog on that, so a Word file or a
 * failed render keeps the narrow dialog. Stepping to another file keeps the
 * width while its page loads rather than snapping narrow and back.
 */
export function useFirstPagePreview({
  file,
  url,
  mimeType,
  fileName,
  fileSize,
}: {
  file?: File;
  url?: string;
  mimeType: string;
  fileName: string;
  fileSize?: number;
}): { wide: boolean; aside: React.ReactNode } {
  const isMobile = useIsMobile();
  const sourceUrl = file ? undefined : url;
  const sourceKey: File | string | undefined = file ?? sourceUrl;
  // The last report: a page count, or null for "nothing to show".
  const [preview, setPreview] = useState<{ key: File | string; pages: number | null } | null>(null);
  const shown =
    preview && preview.key === sourceKey && preview.pages !== null ? { pages: preview.pages } : null;
  const wide = preview?.key === sourceKey ? shown !== null : preview?.pages != null && !!sourceKey;

  const openFullFile = () => {
    if (file) {
      const u = URL.createObjectURL(file);
      window.open(u, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
    } else if (sourceUrl) {
      window.open(sourceUrl, "_blank", "noopener");
    }
  };

  const aside = sourceKey ? (
    <aside
      className={cn(
        "flex-none flex-col gap-2.5 p-4 md:w-[290px] md:p-5",
        wide ? "flex" : "hidden",
        isMobile ? "items-center" : "",
      )}
      style={{
        background: "var(--surface-container-low, #f1f4f6)",
        borderRight: isMobile ? undefined : "1px solid var(--border-light)",
        borderBottom: isMobile ? "1px solid var(--border-light)" : undefined,
      }}
    >
      {/* Mounted while hidden so it can render; `wide` reveals it. */}
      <FileFirstPage
        key={typeof sourceKey === "string" ? sourceKey : `${sourceKey.name}:${sourceKey.size}:${sourceKey.lastModified}`}
        file={file}
        url={sourceUrl}
        mimeType={mimeType}
        fileName={fileName}
        width={isMobile ? 150 : 250}
        onReady={(info) => setPreview({ key: sourceKey, pages: info?.pages ?? null })}
      />
      {shown && (
        <>
          <span style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
            {shown.pages > 1 ? `Page 1 of ${shown.pages}` : "1 page"} · {fileKind(mimeType, fileName)}
            {fileSize ? ` · ${formatSize(fileSize)}` : ""}
          </span>
          <button
            type="button"
            onClick={openFullFile}
            className="inline-flex items-center gap-1.5 self-start font-medium hover:underline"
            style={{ color: "var(--primary-600)", fontSize: "0.875rem" }}
          >
            Open full file
            <ExternalLink className="size-3.5" aria-hidden />
          </button>
        </>
      )}
    </aside>
  ) : null;

  return { wide, aside };
}

function fileKind(mimeType: string, fileName: string): string {
  if (mimeType === "application/pdf") return "PDF";
  if (mimeType.startsWith("image/")) return "Image";
  const ext = fileName.includes(".") ? fileName.split(".").pop() : "";
  return (ext || "File").toUpperCase();
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
