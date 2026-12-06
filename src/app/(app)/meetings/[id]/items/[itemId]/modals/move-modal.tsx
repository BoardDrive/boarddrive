"use client";

import ModalShell, { ModalFooter, ModalHeader, ModalTitle } from "@/components/modal-shell";
import { Button } from "@/components/ui/button";
import { DestinationMeetingSelect } from "./destination-meeting-select";
import { DestinationSectionSelect } from "./destination-section-select";

export interface MoveTargetMeeting {
  id: string;
  title: string;
  date: string;
  status: "DRAFT" | "REVIEW";
}

interface MoveModalProps {
  /** The meeting the item currently lives in — used to mark "(current)". */
  meetingId: string;
  /** The item's current section, hidden from the destination list. */
  sectionId: string;
  meetings: MoveTargetMeeting[];
  targetMeetingId: string;
  onTargetMeetingChange: (meetingId: string) => void;
  sections: { id: string; title: string }[];
  loadingSections: boolean;
  targetSectionId: string;
  onTargetSectionChange: (sectionId: string) => void;
  moving: boolean;
  /** Why the last attempt failed. Shown here, inside the modal, because the page's own error banner sits behind its scrim. */
  error?: string | null;
  onCancel: () => void;
  onMove: () => void;
}

/** Destination picker for moving an item to another section or meeting. */
export default function MoveModal({
  meetingId,
  sectionId,
  meetings,
  targetMeetingId,
  onTargetMeetingChange,
  sections,
  loadingSections,
  targetSectionId,
  onTargetSectionChange,
  moving,
  error,
  onCancel,
  onMove,
}: MoveModalProps) {
  // The item's own section is not a valid destination within its own meeting.
  const visibleSections = sections.filter(
    (s) => targetMeetingId !== meetingId || s.id !== sectionId
  );

  return (
    <ModalShell size="sm" onDismiss={onCancel}>
      <ModalHeader className="px-6 py-5">
        <ModalTitle>Move Item</ModalTitle>
        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          Pick a destination meeting and section.
        </p>
      </ModalHeader>

      {meetings.length > 1 && (
        <div className="px-4 pt-4">
          <label
            htmlFor="move-destination-meeting"
            className="block font-medium mb-1.5"
            style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
          >
            Meeting
          </label>
          <DestinationMeetingSelect
            id="move-destination-meeting"
            meetings={meetings}
            value={targetMeetingId}
            onChange={onTargetMeetingChange}
            currentMeetingId={meetingId}
          />
        </div>
      )}

      <div className={`px-4 pb-3 ${meetings.length > 1 ? "pt-2" : "pt-4"}`}>
        <label
          htmlFor="move-destination-section"
          className="block font-medium mb-1.5"
          style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
        >
          Section
        </label>
        <DestinationSectionSelect
          id="move-destination-section"
          sections={visibleSections}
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
          disabled={moving}
          className="px-5 py-2.5 rounded-lg font-medium transition-colors disabled:opacity-50"
          style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
        >
          Cancel
        </button>
        <Button
          onClick={onMove}
          disabled={!targetSectionId}
          loading={moving}
          className="h-auto rounded-lg px-5 py-2.5 text-[0.9375rem] hover:shadow-md"
        >
          {moving ? "Moving…" : "Move"}
        </Button>
      </ModalFooter>
    </ModalShell>
  );
}
