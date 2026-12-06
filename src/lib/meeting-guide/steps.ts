/**
 * The Meeting Guide: one meeting, start to finish, as a checklist.
 *
 * It lives only where a meeting is being worked on — the agenda editor, the
 * item editor, the draft minutes and Minutes Mode — so it is always about the
 * meeting on screen, and every meeting gets its own checks.
 *
 * Every step is repeatable work ("Add an item", not "Add your first item"), so
 * it stays on the shelf with its Show me after it is checked. A step checks
 * off the first time the district has done it — read from the meeting itself,
 * not from guide clicks, so someone who found the button on their own is not
 * left with an unchecked box — or, for the steps no data can answer (looking
 * at the date, previewing the PDF), the first time its Show me was used.
 *
 * Pure on purpose: the shelf, the route and the demo all read this one list.
 */

/** Roles that build agendas. Admins see the guide too, but the steps marked
 *  `superuserOnly` drive controls only a superuser has; their Show me says so
 *  rather than "try again". */
export const MEETING_GUIDE_ROLES = ["SUPERUSER", "ADMIN"] as const;

/** Where a step's control lives. */
export type GuidePage = "edit" | "item" | "minutes";

export type GuideStepId =
  | "confirm-details"
  | "sections"
  | "add-item"
  | "item-details"
  | "attach"
  | "mark-ready"
  | "ai-review"
  | "preview-print"
  | "publish"
  | "notify-board"
  | "ai-summaries"
  | "ai-podcast"
  | "capture-minutes"
  | "ai-minutes"
  | "draft-minutes"
  | "minutes-quality-review"
  | "finalize-minutes"
  | "file-minutes";

export interface GuideStep {
  id: GuideStepId;
  /** The whole of what the shelf says about a step: 3–5 words, or the product
   *  name from the sales page (e.g. "Minute Maker", "Agenda Quality Review"). */
  title: string;
  page: GuidePage;
  /** data-tour value the spotlight rings. */
  target: string;
  /** data-tour of a menu to open first (see spotlightTarget). */
  openTrigger?: string;
  /** Sold on Pro: drawn with a badge, still shown, still pointed at. */
  pro?: boolean;
  /**
   * Fold the shelf down before ringing. The Quality Review tab is one of the
   * left-dock quick panels, which hide while another left sheet is docked —
   * so with the shelf open there is nothing on screen to point at.
   */
  minimizeShelf?: boolean;
  /** Checked off by its Show me alone; no meeting data can answer it. */
  doneWhenShown?: boolean;
  /** The control is drawn only for superusers (meeting details, sections,
   *  the Tools menu, the minutes editor). */
  superuserOnly?: boolean;
  /** What to say when Tools opens but this row isn't in it. Without one the
   *  shelf assumes the district has the tool switched off. */
  missingNote?: string;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    id: "confirm-details",
    superuserOnly: true,
    title: "Confirm date, time, location",
    page: "edit",
    target: "edit-details",
    doneWhenShown: true,
  },
  {
    id: "sections",
    superuserOnly: true,
    title: "Set up your sections",
    page: "edit",
    target: "edit-add-section",
    doneWhenShown: true,
  },
  {
    id: "add-item",
    title: "Add an item",
    page: "edit",
    // Pro draws this one; elsewhere the shelf rings the dashed "+ Add Item"
    // inside a section instead (TARGET_FALLBACKS in meeting-guide-shelf.tsx).
    target: "edit-add-item",
  },
  {
    id: "item-details",
    title: "Write the item details",
    page: "item",
    target: "item-details-form",
  },
  {
    id: "attach",
    title: "Attach item materials",
    page: "item",
    target: "item-upload",
  },
  {
    id: "mark-ready",
    title: "Mark an item ready",
    page: "item",
    target: "item-status-toggle",
  },
  {
    id: "ai-review",
    title: "Agenda Quality Review",
    // The rail's Quality Review button, which is on the agenda editor as much
    // as on an item — so there is no item to wait for.
    page: "edit",
    target: "quality-review-tab",
    pro: true,
  },
  {
    id: "preview-print",
    title: "Print the agenda PDF",
    page: "edit",
    target: "edit-print",
    doneWhenShown: true,
  },
  {
    id: "publish",
    superuserOnly: true,
    title: "Publish the agenda",
    page: "edit",
    target: "edit-status-published",
    openTrigger: "edit-tools",
  },
  {
    id: "notify-board",
    superuserOnly: true,
    title: "Notify the board",
    page: "edit",
    target: "edit-tools-notify-board",
    openTrigger: "edit-tools",
    // Sending is an email; nothing on the meeting records it.
    doneWhenShown: true,
    missingNote: "Appears once the agenda is in Review or Published.",
  },
  {
    id: "ai-summaries",
    superuserOnly: true,
    title: "Summary Maker",
    page: "edit",
    target: "edit-tools-summary-maker",
    openTrigger: "edit-tools",
    pro: true,
  },
  {
    id: "ai-podcast",
    superuserOnly: true,
    title: "Podcast Maker",
    page: "edit",
    target: "edit-tools-podcast-maker",
    openTrigger: "edit-tools",
    pro: true,
  },
  {
    id: "capture-minutes",
    superuserOnly: true,
    title: "Capture minutes during meeting",
    page: "edit",
    target: "edit-tools-create-minutes",
    openTrigger: "edit-tools",
  },
  {
    id: "ai-minutes",
    superuserOnly: true,
    title: "Minute Maker",
    page: "minutes",
    target: "minutes-tab-ai",
    pro: true,
    // The AI Minutes tab is one of the minutes editor's left-dock tabs, which
    // hide while another left sheet is docked — same as Quality Review.
    minimizeShelf: true,
  },
  {
    id: "draft-minutes",
    superuserOnly: true,
    title: "Draft minutes after meeting",
    page: "edit",
    target: "edit-tools-draft-minutes",
    openTrigger: "edit-tools",
    doneWhenShown: true,
  },
  {
    id: "minutes-quality-review",
    superuserOnly: true,
    title: "Minutes Quality Review",
    page: "minutes",
    target: "minutes-tab-review",
    pro: true,
    minimizeShelf: true,
  },
  {
    id: "finalize-minutes",
    superuserOnly: true,
    title: "Finalize or export minutes",
    page: "edit",
    // The Tools menu's Draft link: the export button is on the page it opens
    // (the separate "Export minutes" row went to the same page and was removed).
    target: "edit-tools-draft-minutes",
    openTrigger: "edit-tools",
  },
  {
    id: "file-minutes",
    superuserOnly: true,
    title: "File approved minutes",
    page: "edit",
    target: "edit-tools-upload-minutes",
    openTrigger: "edit-tools",
  },
];

/**
 * What the meeting says about itself. Built by GET /api/meeting-guide and by
 * the demo's answer to it; nothing in here is a guide click.
 */
export interface MeetingGuideSnapshot {
  meetingId: string | null;
  /** YYYY-MM-DD, for the shelf's header: which meeting these checks are for. */
  meetingDate: string | null;
  /** Item the item-page steps open, in agenda order. Null before any exist. */
  firstItemId: string | null;
  itemCount: number;
  /** Some item has a description or a recommended action. */
  itemWithDetails: boolean;
  attachmentCount: number;
  itemReady: boolean;
  qualityReviewed: boolean;
  published: boolean;
  summaries: boolean;
  podcast: boolean;
  minutesCaptured: boolean;
  /** An AI Minute Maker run for the meeting has finished. */
  aiMinutes: boolean;
  /** A Minutes Quality Review run has finished for this meeting. */
  minutesQualityReviewed: boolean;
  minutesFinalized: boolean;
  minutesFiled: boolean;
}

export const EMPTY_GUIDE_SNAPSHOT: MeetingGuideSnapshot = {
  meetingId: null,
  meetingDate: null,
  firstItemId: null,
  itemCount: 0,
  itemWithDetails: false,
  attachmentCount: 0,
  itemReady: false,
  qualityReviewed: false,
  published: false,
  summaries: false,
  podcast: false,
  minutesCaptured: false,
  aiMinutes: false,
  minutesQualityReviewed: false,
  minutesFinalized: false,
  minutesFiled: false,
};

const DONE_FROM_DATA: Partial<Record<GuideStepId, (s: MeetingGuideSnapshot) => boolean>> = {
  "add-item": (s) => s.itemCount > 0,
  "item-details": (s) => s.itemWithDetails,
  attach: (s) => s.attachmentCount > 0,
  "mark-ready": (s) => s.itemReady,
  "ai-review": (s) => s.qualityReviewed,
  publish: (s) => s.published,
  "ai-summaries": (s) => s.summaries,
  "ai-podcast": (s) => s.podcast,
  "capture-minutes": (s) => s.minutesCaptured,
  "ai-minutes": (s) => s.aiMinutes,
  "minutes-quality-review": (s) => s.minutesQualityReviewed,
  "finalize-minutes": (s) => s.minutesFinalized,
  "file-minutes": (s) => s.minutesFiled,
};

/**
 * Checked steps. Data answers every step it can; `shown` (the Show me clicks
 * this person has made) answers only the steps marked `doneWhenShown`, so
 * pointing at Publish never checks Publish off.
 */
export function completedSteps(
  snapshot: MeetingGuideSnapshot,
  shown: ReadonlySet<string>
): Set<GuideStepId> {
  const done = new Set<GuideStepId>();
  for (const step of GUIDE_STEPS) {
    const fromData = DONE_FROM_DATA[step.id];
    if (fromData?.(snapshot) || (step.doneWhenShown && shown.has(step.id))) {
      done.add(step.id);
    }
  }
  // Finalizing or exporting means minutes were captured and drafted even when
  // those earlier steps left no signal the snapshot can read on its own.
  if (done.has("finalize-minutes")) {
    done.add("capture-minutes");
    done.add("draft-minutes");
  }
  return done;
}

/**
 * Page a step's control lives on, under `base` (the tenant prefix, or
 * `/demo`). Null when it cannot be reached yet — an item step before the
 * meeting has an item — so the caller can point at what comes first.
 */
export function stepHref(
  step: GuideStep,
  snapshot: MeetingGuideSnapshot,
  base: string,
  opts: { demo?: boolean } = {}
): string | null {
  const { meetingId, firstItemId } = snapshot;
  if (!meetingId) return null;
  if (step.page === "edit") return `${base}/meetings/${meetingId}/edit`;
  if (step.page === "minutes") {
    // The demo has no minutes editor; the editor is where its Show me lands.
    return opts.demo
      ? `${base}/meetings/${meetingId}/edit`
      : `${base}/meetings/${meetingId}/minutes-review`;
  }
  return firstItemId ? `${base}/meetings/${meetingId}/items/${firstItemId}` : null;
}

/**
 * The meeting a page is working on, when it is one of the guide's pages:
 * `/meetings/:id/edit`, `/meetings/:id/items/:itemId` and
 * `/meetings/:id/minutes-review`. `path` is without the tenant prefix.
 * Minutes Mode lives on the agenda viewer (`/meetings/:id`), which the guide
 * shows on only while Minutes Mode is open — the viewer says so through the
 * guide's context, since the URL does not.
 */
export function guideMeetingId(path: string, minutesMode = false): string | null {
  const m = path.match(/^\/meetings\/([^/]+)(\/edit|\/items\/[^/]+|\/minutes-review)?\/?$/);
  if (!m) return null;
  if (!m[2] && !minutesMode) return null;
  return m[1];
}
