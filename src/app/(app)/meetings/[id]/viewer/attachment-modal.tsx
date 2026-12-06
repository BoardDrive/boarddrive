"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import type { Attachment } from "@/lib/types";
import type { DocumentNavigation } from "@/components/document-viewer";

const DocumentViewer = dynamic(() => import("@/components/document-viewer"), { ssr: false });

/**
 * Move focus into the dialog on open, close on Escape, and restore focus to the
 * trigger on close so keyboard/screen-reader users aren't stranded.
 *
 * The enter animation is CSS (see .agenda-modal-* in globals.css). There is no
 * exit animation: keeping one meant holding framer-motion's AnimatePresence in
 * the bundle of a page that anonymous visitors load.
 */
export default function AttachmentModal({
  attachment,
  navigation,
  summaryEnabled,
  onClose,
}: {
  attachment: Attachment;
  /** Previous/next across the item's documents. */
  navigation?: DocumentNavigation;
  summaryEnabled: boolean;
  onClose: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);
  // Read through a ref: the parent passes a fresh arrow every render, and
  // re-running the effect would bounce focus out to the trigger and back —
  // which, now that previous/next re-renders the parent, would pull focus
  // off the very button a keyboard user just pressed.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prevFocused?.focus?.();
    };
  }, []);

  if (!mounted) return null;

  // Portaled above the immersive viewer (z-20) and its preview banner. A fixed
  // dialog inside that shell was clipped and sat under in-flow chrome; the
  // panel also used 100dvh while the shell starts below --banner-offset.
  return createPortal(
    <div
      className="agenda-modal-backdrop fixed inset-x-0 bottom-0 top-[var(--banner-offset,0px)] z-[70] flex items-center justify-center p-0 md:p-6"
      style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(4px)" }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Attachment: ${attachment.fileName}`}
        tabIndex={-1}
        // Full screen on a phone; from md up, a rounded frame inset 24px from
        // the available viewport (below app banners), not raw 100dvh.
        className="agenda-modal-panel flex min-h-0 flex-col overflow-hidden outline-none h-full w-full md:max-h-full md:max-w-full md:flex-1 md:rounded-2xl"
        style={{
          background: "var(--card)",
          boxShadow: "0 24px 64px rgba(0,0,0,0.3)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <DocumentViewer
          attachmentId={attachment.id}
          aiSummary={attachment.aiSummary}
          summaryEnabled={summaryEnabled}
          driveFileId={attachment.driveFileId}
          fileName={attachment.fileName}
          mimeType={attachment.mimeType}
          url={attachment.url}
          isPrivate={attachment.isPrivate}
          description={attachment.description ?? undefined}
          fileSize={attachment.fileSize}
          onClose={onClose}
          fillHeight
          // Already the whole viewport; its fullscreen overlay would be identical.
          hideEnlarge
          navigation={navigation}
        />
      </div>
    </div>,
    document.body,
  );
}
