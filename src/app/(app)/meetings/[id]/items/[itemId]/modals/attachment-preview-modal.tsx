"use client";

import dynamic from "next/dynamic";
import ModalShell from "@/components/modal-shell";
import { Attachment } from "@/lib/types";

const DocumentViewer = dynamic(() => import("@/components/document-viewer"), { ssr: false });

interface AttachmentPreviewModalProps {
  attachment: Attachment;
  onClose: () => void;
  /**
   * Overrides the card's footprint. The default is sized to the viewport,
   * which suits opening a preview from a full page; a caller that opens one
   * from inside its own dialog passes that dialog's footprint instead, so
   * the preview lands squarely on top of it rather than at its own size.
   */
  cardClassName?: string;
}

/**
 * Document preview: full screen on a phone, a rounded frame inset 24px from
 * the viewport from md up (same footprint as the meeting viewer's).
 */
export default function AttachmentPreviewModal({
  attachment,
  onClose,
  cardClassName = "rounded-none md:rounded-2xl w-full h-[100dvh] md:w-[calc(100vw-3rem)] md:h-[calc(100dvh-3rem)] max-w-[100vw]",
}: AttachmentPreviewModalProps) {
  return (
    <ModalShell
      onDismiss={onClose}
      scrim="dark"
      mobileFullscreen
      cardClassName={cardClassName}
    >
      <DocumentViewer
        attachmentId={attachment.id}
        driveFileId={attachment.driveFileId}
        fileName={attachment.fileName}
        mimeType={attachment.mimeType}
        url={attachment.url}
        isPrivate={attachment.isPrivate}
        description={attachment.description ?? undefined}
        fileSize={attachment.fileSize}
        onClose={onClose}
        fillHeight
      />
    </ModalShell>
  );
}
