"use client";

import ModalShell, { ModalFooter, ModalHeader, ModalTitle } from "@/components/modal-shell";
import { Button } from "@/components/ui/button";
import { DestinationMeetingSelect } from "./destination-meeting-select";
import { DestinationSectionSelect } from "./destination-section-select";

export interface CopyTargetMeeting {
  id: string;
  title: string;
  date: string;
  status: "DRAFT" | "REVIEW";
}

interface CopyModalProps {
  meetings: CopyTargetMeeting[];
  targetMeetingId: string;
  onTargetMeetingChange: (meetingId: string) => void;
  sections: { id: string; title: string }[];
  loadingSections: boolean;
  targetSectionId: string;
  onTargetSectionChange: (sectionId: string) => void;
  copying: boolean;
  /** Why the last attempt failed. Shown here, inside the modal, because the page's own error banner sits behind its scrim. */
  error?: string | null;
  onCancel: () => void;
  onCopy: () => void;
}

/** Destination picker for copying an item into another (still-editable) meeting. */
export default function CopyModal({
  meetings,
  targetMeetingId,
  onTargetMeetingChange,
  sections,
  loadingSections,
  targetSectionId,
  onTargetSectionChange,
  copying,
  error,
  onCancel,
  onCopy,
}: CopyModalProps) {
  return (
    <ModalShell size="sm" onDismiss={onCancel}>
      <ModalHeader className="px-6 py-5">
        <ModalTitle>Copy Item</ModalTitle>
        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          Pick a destination meeting and section. The original item is left as-is.
        </p>
      </ModalHeader>

      {meetings.length > 1 && (
        <div className="px-4 pt-4">
          <label
            htmlFor="copy-destination-meeting"
            className="block font-medium mb-1.5"
            style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
          >
            Meeting
          </label>
          <DestinationMeetingSelect
            id="copy-destination-meeting"
            meetings={meetings}
            value={targetMeetingId}
            onChange={onTargetMeetingChange}
          />
        </div>
      )}

      <div className={`px-4 pb-3 ${meetings.length > 1 ? "pt-2" : "pt-4"}`}>
        <label
          htmlFor="copy-destination-section"
          className="block font-medium mb-1.5"
          style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
        >
          Section
        </label>
        <DestinationSectionSelect
          id="copy-destination-section"
          sections={sections}
          loading={loadingSections}
          value={targetSectionId}
          onChange={onTargetSectionChange}
        />
      </div>

      {error && (
        <p
          role="alert"
          className="mx-4 mb-3 rounded-lg px-4 py-3"
          style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.9375rem" }}
        >
          {error}
        </p>
      )}

      <ModalFooter className="px-6 py-4 flex items-center justify-end gap-3">
        <button
          onClick={onCancel}
          disabled={copying}
          className="px-5 py-2.5 rounded-lg font-medium transition-colors disabled:opacity-50"
          style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
        >
          Cancel
        </button>
        <Button
          onClick={onCopy}
          disabled={!targetSectionId}
          loading={copying}
          className="h-auto rounded-lg px-5 py-2.5 text-[0.9375rem] hover:shadow-md"
        >
          {copying ? "Copying…" : "Copy"}
        </Button>
      </ModalFooter>
    </ModalShell>
  );
}
