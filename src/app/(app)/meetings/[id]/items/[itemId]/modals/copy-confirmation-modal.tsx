"use client";

import ModalShell, { ModalBody, ModalFooter, ModalHeader, ModalTitle } from "@/components/modal-shell";

export interface CopyConfirmation {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  newItemId: string;
  attachmentErrors: string[];
}

interface CopyConfirmationModalProps {
  confirmation: CopyConfirmation;
  /** Dismisses this modal and navigates to the new copy's item editor. */
  onOpenCopy: (meetingId: string, itemId: string) => void;
  onClose: () => void;
}

/** Shown after an item is copied into a different meeting. */
export default function CopyConfirmationModal({
  confirmation,
  onOpenCopy,
  onClose,
}: CopyConfirmationModalProps) {
  return (
    <ModalShell size="sm" onDismiss={onClose}>
      <ModalHeader className="px-6 py-5">
        <ModalTitle>Item Copied</ModalTitle>
      </ModalHeader>
      <ModalBody
        scroll={false}
        className="px-6 py-5"
        style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.5 }}
      >
        <p>
          A copy of this item was added to <strong>{confirmation.meetingTitle}</strong>
          {confirmation.meetingDate && (
            <>
              {" "}on{" "}
              {new Date(confirmation.meetingDate + "T00:00:00").toLocaleDateString("en-US", {
                weekday: "short",
                month: "long",
                day: "numeric",
                year: "numeric",
              })}
            </>
          )}
          . It starts as Draft, and this item is unchanged.
        </p>
        {confirmation.attachmentErrors.length > 0 && (
          <p className="mt-3" style={{ color: "var(--danger)" }}>
            Couldn&apos;t copy {confirmation.attachmentErrors.length === 1 ? "this file" : "these files"}:{" "}
            {confirmation.attachmentErrors.join(", ")}. Everything else copied over.
          </p>
        )}
      </ModalBody>
      <ModalFooter className="px-6 py-4 flex items-center justify-end gap-3">
        <button
          onClick={onClose}
          className="px-5 py-2.5 rounded-lg font-medium transition-colors"
          style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
        >
          Stay Here
        </button>
        <button
          onClick={() => onOpenCopy(confirmation.meetingId, confirmation.newItemId)}
          className="px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
          style={{ background: "var(--primary-900)", fontSize: "0.9375rem" }}
        >
          Open Copy
        </button>
      </ModalFooter>
    </ModalShell>
  );
}
