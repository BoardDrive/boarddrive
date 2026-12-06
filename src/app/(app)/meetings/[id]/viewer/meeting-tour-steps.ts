import type { TourStep } from "@/components/guided-tour";

export const MEETING_TOUR_STEPS: TourStep[] = [
  {
    target: "meeting-info",
    title: "Meeting Details",
    description:
      "View the meeting title, date, time, and location at a glance.",
    placement: "bottom",
  },
  {
    target: "meeting-agenda-nav",
    title: "Agenda Sidebar",
    description:
      "Every section of the agenda is listed here. Click one to read its items and attachments on the right.",
    placement: "right",
  },
  {
    // Drawn only for readers who can see private content, and only when the
    // district publishes agendas publicly — otherwise the step drops itself.
    target: "meeting-visibility-toggle",
    title: "Board view & Public view",
    description:
      "Board view shows everything your role can see, including board-only material. Switch to Public view to check the agenda exactly as the public sees it.",
    placement: "right",
  },
  {
    target: "meeting-content",
    title: "Section Items",
    description:
      "Every item in the selected section appears here with its description and attachments. Click a document to open it without leaving the agenda.",
    placement: "bottom",
  },
  {
    target: "meeting-private-marker",
    title: "Board-only sections",
    description:
      "This lock marks a closed-session section. Its title is on the public agenda, but its items and files are board-only and shouldn't be shared.",
    placement: "right",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER", "STAFF", "ADMIN", "SUPERUSER", "PLATFORM_ADMIN"],
  },
  {
    target: "meeting-recommended-action",
    title: "Recommended action",
    description:
      "The action the board is asked to take appears under the item's title. It's board-only, so it hides when you switch to Public view.",
    placement: "left",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER", "STAFF", "ADMIN", "SUPERUSER", "PLATFORM_ADMIN"],
  },
  {
    // The target wraps the item's Private note (`aiSummary`), not the AI
    // Board Summary — the viewer does not render that one.
    target: "meeting-ai-summary",
    title: "Private note",
    description:
      "Background for the board from district staff, kept off the public agenda. The lock means board-only. It hides in Public view, so don't share it.",
    placement: "left",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER", "STAFF", "ADMIN", "SUPERUSER", "PLATFORM_ADMIN"],
  },
  {
    target: "meeting-text-size",
    title: "Text size & keyboard",
    description:
      "Drag the slider (or tap the small or large T) to resize the text. ↑ ↓ scroll the agenda, and ← → jump between sections.",
    // Right of the sidebar scrubber — left placement sits past the dock edge
    // and gets clipped.
    placement: "right",
  },
];
