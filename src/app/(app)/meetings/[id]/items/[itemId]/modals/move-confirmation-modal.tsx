"use client";

import ModalShell, { ModalBody, ModalFooter, ModalHeader, ModalTitle } from "@/components/modal-shell";

export interface MoveConfirmation {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
}

interface MoveConfirmationModalProps {
  confirmation: MoveConfirmation;
  /** Dismisses this modal and navigates to the destination meeting's editor. */
  onOpenAgenda: (meetingId: string) => void;
}

/** Shown after an item is moved to a different meeting. */
export default function MoveConfirmationModal({
  confirmation,
  onOpenAgenda,
}: MoveConfirmationModalProps) {
  return (
    <ModalShell size="sm">
      <ModalHeader className="px-6 py-5">
        <ModalTitle>Item Moved</ModalTitle>
      </ModalHeader>
      <ModalBody
        scroll={false}
        className="px-6 py-5"
        style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.5 }}
      >
        <p>
          This item has been moved to <strong>{confirmation.meetingTitle}</strong>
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
          .
        </p>
        <p className="mt-3" style={{ color: "var(--text-muted)" }}>
          Continuing will open that meeting&apos;s agenda editor.
        </p>
      </ModalBody>
      <ModalFooter className="px-6 py-4 flex items-center justify-end gap-3">
        <button
          onClick={() => onOpenAgenda(confirmation.meetingId)}
          className="px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
          style={{ background: "var(--primary-900)", fontSize: "0.9375rem" }}
        >
          Open Agenda
        </button>
      </ModalFooter>
    </ModalShell>
  );
}
