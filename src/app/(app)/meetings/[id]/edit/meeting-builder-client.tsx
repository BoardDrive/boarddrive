"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Pencil,
  Eye,
  Clock,
  MapPin,
  ChevronDown,
  Plus,
  GripVertical,
  Check,
  Lock,
  Printer,
} from "lucide-react";
import EditorHeader, { useHiddenBehindChrome } from "@/components/editor-header";
import MeetingDateTile from "@/components/meeting-date-tile";
import { ToolsGearIcon } from "@/components/icons/tools-gear-icon";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE, CHROME_LABELED_CLASS } from "@/lib/editor-chrome";
import { ChromeLabel } from "@/components/chrome-label";

import { createApi } from "@/lib/api-client";
import { timeTo12h, timeTo24h } from "@/lib/meeting-time";
import { Meeting, Section, AgendaItem, ItemStatus, Role, type UpdateSection } from "@/lib/types";
import { saveFailureMessage } from "@/lib/save-failure";
import { useAsyncAction } from "@/lib/use-async-action";
import type { ToolsVisibilityConfig } from "@/lib/tools-config";
import SuccessDialog from "@/components/success-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Button,
  MEETING_TILE_DATE_CAPTION,
  MEETING_TILE_DAY,
  MEETING_TILE_DETAILS,
  MEETING_TILE_INFO,
  MEETING_TILE_ICON,
  MEETING_TILE_ICON_STROKE,
  MEETING_TILE_LABEL,
  MEETING_TILE_TITLE,
} from "@/components/ui/button";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TourStep } from "@/components/guided-tour";
import { PublishedFreezeBanner } from "@/components/published-freeze-banner";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import { canCreateItem } from "@/lib/permissions";
import { isDemoPath } from "@/lib/demo/constants";
import { useRole } from "@/lib/role-context";
import { useTenantApiPrefix, useTenantApiSlug } from "@/lib/use-tenant-api-prefix";
import { usePublicEmbargo } from "@/components/public-embargo-bar";
import { useRegisterQuickNav, useQuickNav, useRegisterQuickNavTools } from "../items/quick-nav-context";
import type { QuickNavToolsBridge } from "../items/quick-nav-context";
import type { QuickNavSection } from "../items/agenda-quick-nav";
import { takeAddItemSection, takeFocusSection } from "@/lib/add-item-handoff";
import { markViewerReturn } from "@/lib/viewer-return-handoff";
// Restyled Tools menu with grouped tool columns.
import MeetingActionsMenu from "./meeting-tools-menu";
import MeetingPrintMenu from "./meeting-print-menu";
import type { MeetingToolFlags, StatusOption } from "./meeting-menu-types";
import ConfirmDialog from "@/components/confirm-dialog";
import { useDownload } from "@/lib/use-download";
import { usePacketOptionsPrefetch } from "@/lib/use-packet-options-prefetch";
import { flushTenantDataMutations, markTenantDataMutated } from "@/lib/tenant-data-freshness";
import { rememberMeetingDate } from "@/lib/known-meeting-dates";
import { clearItemEditCache, fetchItemEditData, useItemEditWarmup } from "@/lib/use-item-edit-prefetch";
import { ContentReveal } from "@/components/content-reveal";
import { AgendaSearchBar } from "@/ee/client";
import { invalidatePublicConfig, useFreeReleaseBlock } from "@/lib/public-config";
import RefusalLinks from "@/components/refusal-links";
import { parseReleasedMeeting, type ReleasedMeetingRef } from "@/lib/released-meeting";
import {
  SortableSection,
  splitTitle,
  toAlpha,
  renumberTitles,
  type AgendaEditorItem,
} from "@/components/agenda-editor/agenda-editor";

/** Keep the status-change overlay on screen long enough to read the mark. */
function holdStatusBusy(startedAt: number) {
  const remaining = 700 - (Date.now() - startedAt);
  if (remaining > 0) return new Promise((r) => setTimeout(r, remaining));
}

type StatusChangeKind = "publish" | "unpublish" | "review" | "draft";

/** An inline refusal, shown beside the control that failed. */
function StatusErrorNote({
  message,
  className,
  releasedMeeting,
  upgradeUrl,
}: {
  message: string | null;
  className?: string;
  /** FREE: the meeting that already holds the district's one release. */
  releasedMeeting?: ReleasedMeetingRef | null;
  upgradeUrl?: string | null;
}) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className={`rounded-lg px-3 py-2 text-left ${className ?? ""}`}
      style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.875rem" }}
    >
      {message}
      <RefusalLinks releasedMeeting={releasedMeeting} upgradeUrl={upgradeUrl} />
    </p>
  );
}

const STATUS_FAILURE_VERB: Record<StatusChangeKind, string> = {
  publish: "publish this meeting",
  unpublish: "unpublish this meeting",
  review: "move this meeting to review",
  draft: "move this meeting back to draft",
};

const STATUS_NETWORK_ERROR =
  "Couldn't reach the server. Check your connection and try again.";

/** What a refused request said, plus where to go from there when it is a plan limit. */
interface Refusal {
  message: string;
  upgradeUrl?: string;
  releasedMeeting?: ReleasedMeetingRef;
}

async function refusalDetails(res: Response, fallback: string): Promise<Refusal> {
  try {
    const body = (await res.json()) as {
      error?: unknown;
      upgradeUrl?: unknown;
      releasedMeeting?: unknown;
    } | null;
    const reason = body?.error;
    return {
      message: typeof reason === "string" && reason.trim() ? reason.trim() : fallback,
      ...(typeof body?.upgradeUrl === "string" ? { upgradeUrl: body.upgradeUrl } : {}),
      ...(parseReleasedMeeting(body?.releasedMeeting)
        ? { releasedMeeting: parseReleasedMeeting(body?.releasedMeeting)! }
        : {}),
    };
  } catch {
    // Not JSON (a proxy error page, say): the fallback is all there is to say.
    return { message: fallback };
  }
}

/** The server's own reason for a refused request, else `fallback`. */
async function refusalReason(res: Response, fallback: string): Promise<string> {
  return (await refusalDetails(res, fallback)).message;
}

function statusNoticeCopy(
  kind: StatusChangeKind,
  meetingTitle: string,
  phase: "working" | "done",
) {
  const name = <strong style={{ color: "var(--text)" }}>{meetingTitle}</strong>;
  const working = phase === "working";
  switch (kind) {
    case "draft":
      return {
        title: working ? "Will move to Draft" : "Moved to Draft",
        body: working
          ? <>{name} will be back in draft. Board presidents will no longer see it in their dashboard.</>
          : <>{name} is back in draft. Board presidents will no longer see it in their dashboard.</>,
      };
    case "review":
      return {
        title: working ? "Will move to Review" : "Moved to Review",
        body: working
          ? <>{name} will be in review. Board presidents will be able to see it in their dashboard.</>
          : <>{name} is now in review. Board presidents can see it in their dashboard.</>,
      };
    case "publish":
      return {
        title: working ? "Meeting will be published" : "Meeting published",
        body: working
          ? <>{name} will be publicly accessible.</>
          : <>{name} is now publicly accessible.</>,
      };
    case "unpublish":
      return {
        title: working ? "Meeting will be unpublished" : "Meeting unpublished",
        body: working
          ? <>{name} will no longer be publicly accessible.</>
          : <>{name} is no longer publicly accessible.</>,
      };
  }
}

/** The Tools trigger is a toggle, and clicking the tour's own Next already
 *  dismisses the popover (an outside pointerdown). A blind click would then
 *  reopen it over the next step, so set the state rather than flip it. */
function setToolsMenuOpen(open: boolean) {
  const btn = document.querySelector('[data-tour="edit-tools"]') as HTMLElement | null;
  if (!btn) return;
  const isOpen = btn.getAttribute("aria-expanded") === "true";
  if (isOpen !== open) btn.click();
}

/** The left-rail tabs (Agenda, Quality Review, Guide) are toggles whose open
 *  state is `aria-expanded`. Set the state rather than flip it, for the same
 *  reason as the Tools menu above. A tab that is not on the page (no sections
 *  yet, or below `md`) is left alone. */
function setRailTabOpen(tourTarget: string, open: boolean) {
  const btn = document.querySelector(`[data-tour="${tourTarget}"]`) as HTMLElement | null;
  if (!btn) return;
  if ((btn.getAttribute("aria-expanded") === "true") !== open) btn.click();
}

const EDIT_TOUR_STEPS: TourStep[] = [
  {
    target: "_welcome",
    title: "Building this agenda",
    description:
      "A short walkthrough of the meeting card, sections, and items. You can skip any time, or replay it later from Help.",
    // Start with the agenda quick view closed; the Agenda Outline step opens it.
    onEnterDelay: 0,
    onEnter: () => setRailTabOpen("agenda-quick-tab", false),
  },
  {
    target: "edit-meeting-tile",
    title: "Meeting Card",
    description:
      "Your meeting at a glance: date, title, time, location and status. View previews the agenda and Print downloads it as a PDF. Superusers also get Details to edit the meeting, Tools, and a status badge you can click to change it.",
    placement: "bottom",
  },
  {
    target: "edit-print",
    title: "Print",
    description:
      "Download the agenda as a PDF: the Public Agenda, plus the Board Agenda, Public and Board Packets, and the AI Summary where your role and plan include them. Check it here before you publish.",
    placement: "bottom",
  },
  {
    target: "edit-section-card",
    title: "Agenda Sections",
    description:
      "Each section groups related items. Click the chevron or number badge to expand or collapse it. Superusers can rename a section by clicking its title, until the agenda is published.",
    placement: "bottom",
    onEnterDelay: 600,
    onEnter: () => {
      const titleBtn = document.querySelector(
        '[data-tour="edit-section-card"] [aria-expanded]'
      ) as HTMLElement | null;
      if (titleBtn?.getAttribute("aria-expanded") === "false") {
        titleBtn.click();
      }
    },
  },
  {
    target: "edit-agenda-item",
    title: "Agenda Items",
    description:
      "Click an item to edit its title, description, recommended action and attachments. On each row, DRAFT/READY tracks whether it's finished, PUBLIC/PRIVATE controls what the public sees, and the grip lets you drag it into a new order.",
    placement: "bottom",
  },
  {
    target: "edit-section-add-item",
    title: "Add Item to Section",
    description:
      "Use the dashed button inside a section to add a new agenda item directly to that section.",
    placement: "bottom",
  },
  {
    target: "edit-section-controls",
    title: "Section Options",
    description:
      "Toggle a section private to hide its content from the public agenda (the section title still shows), or delete the section entirely. Both lock once the agenda is published.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN"],
  },
  {
    // No simulated "Expand all" click: the sections step above has just
    // expanded one, so that button reads as collapse-all by now and the demo
    // left every section closed after the tour.
    target: "edit-construction",
    title: "Expand & Reorder",
    description:
      "Collapse or expand every section at once. Reorder lets you drag whole sections into a new order; press Save when you're done. To move an item, drag it by its own grip.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN"],
    simulateClickDelay: 600,
    simulateClicks: [
      { selector: '[data-tour-click="edit-reorder-btn"]' },
    ],
    onExit: () => {
      const doneBtn = document.querySelector('[data-tour-click="edit-done-reordering"]') as HTMLElement | null;
      doneBtn?.click();
    },
  },
  {
    target: "edit-tools",
    title: "Tools Menu",
    description:
      "Tools holds the board tools (AI summaries and podcast where your district has them, Notify Board once the agenda is in Review or Published), the minutes steps from capture to filing the approved copy, and Delete Meeting and status changes at the bottom. Agenda and packet downloads live in Print.",
    placement: "left",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN"],
    onEnterDelay: 200,
    onEnter: () => setToolsMenuOpen(true),
    onExit: () => setToolsMenuOpen(false),
  },
  {
    target: "edit-search",
    title: "Search Agenda Items",
    description:
      "Filter the agenda to items whose titles match what you type. Clear the box to see everything again.",
    placement: "bottom",
  },
  {
    target: "edit-add-item",
    title: "Add Items",
    description:
      "Add a new agenda item to any section from one place: choose the section, then fill in details and attachments.",
    placement: "bottom",
  },
  {
    target: "edit-add-section",
    title: "Add Sections",
    description:
      "Add a new section to the end of the agenda, then use Reorder to move it into place. Section numbering updates automatically.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN"],
  },
  // The three sheets on the left rail. Each step is skipped on its own when
  // its tab is not on the page (no quick view before the agenda has sections).
  // Each opens its own sheet; leaving the last one opens the agenda quick view
  // and leaves it there (also when the tour ends on it).
  {
    target: "agenda-quick-tab",
    title: "Agenda Outline",
    description:
      "Opens the whole agenda as an outline — every section and item on one page. Click an item to jump straight to it, or add one to a section without leaving where you are.",
    placement: "right",
    onEnter: () => setRailTabOpen("agenda-quick-tab", true),
  },
  {
    target: "quality-review-tab",
    title: "Quality Review",
    description:
      "An AI proofread of the whole agenda: missing motions, unclear wording, typos and compliance gaps, each linked to its item, which you can mark Fixed or Ignore. It's a paid-plan tool for superusers; otherwise the tab explains how to get it.",
    placement: "right",
    onEnter: () => setRailTabOpen("quality-review-tab", true),
  },
  {
    target: "meeting-guide-tab",
    title: "Meeting Guide",
    description:
      "A checklist that follows this meeting from setup to approved minutes. Each step is ticked off as you go, and Show me points at the control that does it.",
    placement: "right",
    onEnter: () => setRailTabOpen("meeting-guide-tab", true),
    // The agenda tab closes the Guide itself before it opens the outline.
    onExit: () => setRailTabOpen("agenda-quick-tab", true),
  },
];
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

// All three render behind a `{state && ...}` guard, so none is needed to paint
// the builder. AddItemWizardModal is the costly one — it reaches TipTap through
// DescriptionEditor.
const AddItemWizardModal = dynamic(() => import("./add-item-wizard-modal"), { ssr: false });
const BoardPacketOptionsModal = dynamic(() => import("@/components/board-packet-options-modal"), { ssr: false });
const MinutesModal = dynamic(() => import("@/components/minutes-modal"), { ssr: false });
const PublishChecklist = dynamic(() => import("@/components/publish-checklist"), { ssr: false });

/**
 * The five fields the details tile edits, as one comparable value — so
 * "has anything changed?" is asked in one place and cannot drift from the
 * payload it guards.
 */
function meetingDetails(m: Meeting): string {
  return JSON.stringify([m.title, m.type, m.date, m.time, m.location]);
}

export default function MeetingBuilderClient({
  initialMeeting,
  role,
  initialToolsConfig,
  qualityReviewAvailable,
}: {
  initialMeeting: Meeting;
  /** Seeded from /edit-data so Tools has minutes status on first open. */
  role: Role;
  initialToolsConfig: ToolsVisibilityConfig;
  /**
   * Whether the Agenda / AI Review edge tabs may show the review tab —
   * capability + role + an existing review, decided by edit-data.
   */
  qualityReviewAvailable: boolean;
}) {
  const { isProEnabled, user } = useRole();
  const tenantSlug = useTenantApiSlug();
  const embargoFor = usePublicEmbargo();
  const prefix = useTenantApiPrefix();
  // deferRefresh: this page renders nothing on the server, so a router-cache
  // invalidation fired from here re-renders the chrome and nothing else — and
  // one user action fans out into many writes (reordering a section saves
  // every item it moved). The cache is still marked dirty; the refresh is paid
  // when leaving for a route that actually renders server data.
  const api = createApi(tenantSlug, { deferRefresh: true });
  const warmItemEdit = useItemEditWarmup(prefix);

  /** The details the server is known to hold — see saveMeetingDetails. */
  const savedDetailsRef = useRef(meetingDetails(initialMeeting));
  const isSuperuser = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  const isAdminOrAbove = role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN";
  const router = useRouter();
  const pathname = usePathname();
  const [meeting, setMeeting] = useState<Meeting>(
    { ...initialMeeting, sections: initialMeeting.sections.map((s) => ({ ...s, items: [...s.items] })) }
  );
  // FREE's one release already spent on another meeting: say so before the
  // person confirms moving this one to review (the server refuses it anyway).
  const releaseBlock = useFreeReleaseBlock(meeting);
  const isPublished = meeting.status === "PUBLISHED";
  const staffReadOnly = !isSuperuser && isPublished;
  // The API refuses notice-bearing edits once a meeting is posted
  // (`publish-freeze.ts`). This is the same condition, so the controls it
  // refuses are disabled here rather than failing silently on save.
  const noticeLocked = isNoticeFrozen(meeting.status);

  // Filter out private sections for non-admin/superuser users.
  // Normalize optional boolean fields to required booleans for AgendaEditorSection.
  const normalizeSections = (ss: typeof meeting.sections) =>
    ss.map((s) => ({ ...s, motionIsReady: s.motionIsReady ?? false, descriptionIsPrivate: s.descriptionIsPrivate ?? false, descriptionIsReady: s.descriptionIsReady ?? false, motionSortOrder: s.motionSortOrder ?? 0 }));
  const visibleSections = isAdminOrAbove
    ? normalizeSections(meeting.sections)
    : normalizeSections(meeting.sections.filter((s) => !s.isPrivate));
  const [searchQuery, setSearchQuery] = useState("");
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredSections = normalizedSearch
    ? visibleSections
        .map((s) => ({ ...s, items: s.items.filter((i) => i.title.toLowerCase().includes(normalizedSearch)) }))
        .filter((s) => s.items.length > 0)
    : visibleSections;
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [showUnpublishModal, setShowUnpublishModal] = useState(false);
  const [showMoveToReviewModal, setShowMoveToReviewModal] = useState(false);
  const [showMoveToDraftModal, setShowMoveToDraftModal] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    kind: StatusChangeKind;
    meetingTitle: string;
    phase: "working" | "done";
  } | null>(null);
  /** Why the last Unpublish / Move to Draft / Move to Review / Publish was
   *  refused, shown inside the dialog that reopens. */
  const [statusError, setStatusError] = useState<({
    kind: StatusChangeKind;
  } & Refusal) | null>(null);
  const [editDetailsModalOpen, setEditDetailsModalOpen] = useState(false);
  /** The Details fields autosave on blur; this is the last save's refusal. */
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [committeeError, setCommitteeError] = useState<string | null>(null);
  const [committeeSaving, setCommitteeSaving] = useState(false);
  const [reorderingSections, setReorderingSections] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set(meeting.sections.map((s) => s.id));
    try {
      const stored = localStorage.getItem(`agenda-collapsed-${meeting.id}`);
      return stored ? new Set(JSON.parse(stored)) : new Set(meeting.sections.map((s) => s.id));
    } catch {
      return new Set(meeting.sections.map((s) => s.id));
    }
  });
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showMinutesUpload, setShowMinutesUpload] = useState(false);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [showPrintMenu, setShowPrintMenu] = useState(false);
  /**
   * The header's Tools and Print menus are SEPARATE instances from the hero
   * tile's, so they need their own open state. Sharing it would open both
   * popovers at once — the hero is still mounted when the header is carrying
   * its controls, just scrolled out of sight, and a popover anchored off
   * screen is a menu that swallows the next click.
   */
  const [showHeaderActionsMenu, setShowHeaderActionsMenu] = useState(false);
  const [showHeaderPrintMenu, setShowHeaderPrintMenu] = useState(false);
  /** The hero tile and the sticky header, so the header can tell when the
   *  hero has gone behind it and take over its controls. */
  const heroRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const heroHidden = useHiddenBehindChrome(heroRef, headerRef);
  const [hasApprovedMinutes, setHasApprovedMinutes] = useState(false);

  // Shared classes for the Tools/Print triggers, which render as a full-width
  // row on mobile and an 84px action tile on desktop.
  const menuTriggerTileClass =
    "w-full transition-transform active:scale-[0.97] md:size-[84px] md:w-[84px] md:flex-col md:gap-2 md:rounded-xl md:px-2 md:transition-all md:duration-200 md:active:scale-[0.98]";
  // Desktop popover panel. Both menus become a bottom drawer below `md`
  // (ResponsiveMenu), which is full-bleed and ignores this — the mobile widths
  // stay only as the shape of the popover in the frame before the viewport
  // check has run.
  // border-border/50: the panel already carries a shadow, so the full-strength
  // border on top of it read as a hard black outline around the dropdown.
  const menuPanelClass =
    "w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] border-border/50 p-0 md:w-max";
  const [packetMode, setPacketMode] = useState<"board" | "public" | null>(null);
  // Seeded from /edit-data so the Tools menu reflects the right toggles on
  // first paint — the effect below only has to cover an admin changing
  // settings in ANOTHER tab, which is why it no longer asks on mount.
  const [toolFlags, setToolFlags] = useState<MeetingToolFlags>({
    aiItemSummaryEnabled: initialToolsConfig.aiItemSummaryEnabled,
    aiMeetingFeedbackEnabled: initialToolsConfig.aiMeetingFeedbackEnabled,
    aiPodcastEnabled: initialToolsConfig.aiPodcastEnabled,
    aiPhoneBriefingEnabled: initialToolsConfig.aiPhoneBriefingEnabled,
    showMoveToReview: initialToolsConfig.showMoveToReview,
    showGenerateNarrative: initialToolsConfig.showGenerateNarrative,
    showMotionTracking: initialToolsConfig.showMotionTracking,
    showSummary: initialToolsConfig.showSummary,
    aiConsentActionEnabled: initialToolsConfig.aiConsentActionEnabled,
  });
  const { download: downloadPdf } = useDownload();
  const { prefetch: prefetchPacketOptions, getPrefetched: getPrefetchedPacketOptions } =
    usePacketOptionsPrefetch(prefix);
  // Every write below is optimistic. When the server refuses one, the agenda is
  // put back the way it was and the reason lands here — silently keeping a
  // local change the server rejected is how an editor ends up showing an agenda
  // that does not exist.
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveErrorRef = useRef<HTMLDivElement | null>(null);
  // The banner sits at the top of a long page: bring it into view so a refused
  // save (made from a modal that has just closed, or far down the agenda) is seen.
  useEffect(() => {
    if (saveError) saveErrorRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [saveError]);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingSectionId, setDeletingSectionId] = useState<string | null>(null);
  const [deletingItem, setDeletingItem] = useState<{ sectionId: string; itemId: string } | null>(null);
  const [wizardSectionId, setWizardSectionId] = useState<string | null>(null);
  // Drag-and-drop entry point for moving an item to another section of THIS
  // meeting — set when the item is dropped on a section's green move tile
  // (SortableSection's onRequestMoveItem), cleared on cancel/confirm/error.
  const [moveRequest, setMoveRequest] = useState<{
    sourceSectionId: string;
    itemId: string;
    itemTitle: string;
  } | null>(null);
  const [moveTargetSectionId, setMoveTargetSectionId] = useState<string | null>(null);
  const [movingItem, setMovingItem] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem(`agenda-collapsed-${meeting.id}`, JSON.stringify(Array.from(collapsedSections)));
    } catch {
      // Silently fail if localStorage is unavailable
    }
  }, [collapsedSections, meeting.id]);

  useEffect(() => {
    const applyConfig = (data: Record<string, unknown>) => {
      setToolFlags({
        aiItemSummaryEnabled: data.aiItemSummaryEnabled === true,
        aiMeetingFeedbackEnabled: data.aiMeetingFeedbackEnabled === true,
        aiPodcastEnabled: data.aiPodcastEnabled === true,
        aiPhoneBriefingEnabled: data.aiPhoneBriefingEnabled === true,
        showMoveToReview: data.showMoveToReview !== false,
        showGenerateNarrative: data.showGenerateNarrative !== false,
        showMotionTracking: data.showMotionTracking !== false,
        showSummary: data.showSummary !== false,
        aiConsentActionEnabled: (data.features as Record<string, { enabled?: boolean }> | undefined)?.aiConsentActionEnabled?.enabled !== false,
      });
    };
    // No fetch on mount: /edit-data resolved every one of these flags
    // server-side for this request, through the same settings cache
    // /api/config/public reads, so the refetch could not answer differently —
    // it only cost a serverless invocation, an auth resolve and a settings
    // read on the open of every agenda. What it did cover is a district
    // changing a toggle in ANOTHER tab, which is what this handler keeps.
    const fetchConfig = () =>
      fetch(`${prefix}/api/config/public`)
        .then(r => r.ok ? r.json() : null)
        .then(data => { if (data) applyConfig(data); })
        .catch(() => {});
    const onVisible = () => { if (document.visibilityState === "visible") fetchConfig(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [prefix]);

  // Whether an approved minutes file has been uploaded — gates the "Approved
  // Minutes" download in the Print menu. Re-checks when the upload modal closes.
  useEffect(() => {
    let cancelled = false;
    // Waits for the page to settle. It gates one row inside the Print menu,
    // which is closed on arrival — no reason for it to share the open with
    // /edit-data and the editor's own chunks. Same shape as the Tools menu's
    // minutes-status warm-up, and well ahead of a human reaching the menu.
    const load = () => {
      fetch(`${prefix}/api/meetings/${meeting.id}/minutes-file`)
        .then(r => r.ok ? r.json() : null)
        .then(json => {
          if (!cancelled) setHasApprovedMinutes(Array.isArray(json?.data) && json.data.length > 0);
        })
        .catch(() => {});
    };
    const idle = window.requestIdleCallback?.(load);
    const timer = idle === undefined ? window.setTimeout(load, 1000) : null;
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [prefix, meeting.id, showMinutesUpload]);

  const deleteConfirmPhrase = `delete ${new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}`;

  /**
   * The three status-change confirmations share one success dialog: it opens
   * immediately in the busy/future-tense state, then flips to done.
   */
  const changeStatus = async (
    action: "unpublish" | "move-to-draft" | "move-to-review",
    nextStatus: Meeting["status"],
    kind: Exclude<StatusChangeKind, "publish">,
    setModal: (open: boolean) => void,
  ) => {
    const meetingTitle = meeting.title;
    setStatusError(null);
    setModal(false);
    setStatusNotice({ kind, meetingTitle, phase: "working" });
    const startedAt = Date.now();
    // A refused or unreachable request must always take the busy dialog down
    // and put the confirm back WITH the reason; a throw used to leave the
    // busy dialog up forever.
    let failure: Refusal | null = null;
    try {
      const res = await fetch(`${prefix}/api/meetings/${meeting.id}/${action}`, { method: "POST" });
      if (!res.ok) {
        failure = await refusalDetails(res, `Couldn't ${STATUS_FAILURE_VERB[kind]}. Try again.`);
      }
    } catch (err) {
      console.error(`[/api/meetings/${action}] failed:`, err);
      failure = { message: STATUS_NETWORK_ERROR };
    }
    if (failure !== null) {
      setStatusNotice(null);
      setStatusError({ kind, ...failure });
      setModal(true);
      return;
    }
    // Moving to review may have claimed FREE's one release; the cached
    // public config names the released meeting (useProEnabledFor).
    invalidatePublicConfig();
    // Status is rendered by the viewer and the archive, both server pages.
    markTenantDataMutated();
    await holdStatusBusy(startedAt);
    setMeeting({ ...meeting, status: nextStatus });
    setStatusNotice({ kind, meetingTitle, phase: "done" });
  };

  const handleDeleteMeeting = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.meetings.delete(meeting.id);
      // Landing on a server-rendered route, so the deferred invalidation has
      // to be cashed in first — the dashboard must not replay a cached payload
      // that still lists this meeting.
      flushTenantDataMutations();
      router.push(`${prefix}/dashboard`);
    } catch (err) {
      console.error("[/api/meetings/delete] failed:", err);
      setDeleteError(
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Couldn't delete this meeting. Check your connection and try again.",
      );
      setDeleting(false);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  /**
   * The latest committed agenda, for reads that happen AFTER an await.
   *
   * A handler that resumes from a round trip must not rebuild state from the
   * `meeting` it captured before it: `addSectionAt` waits about a second for
   * the create, and renumbering from that pre-click snapshot silently threw
   * away anything typed or added while the request was in flight.
   */
  const meetingRef = useRef(meeting);
  useEffect(() => {
    meetingRef.current = meeting;
  }, [meeting]);

  /**
   * Run an optimistic write: apply it locally, send it, and put the agenda back
   * if the server refuses.
   *
   * Every handler here used to swallow its catch with a note saying local
   * state was already updated, which meant a refusal was indistinguishable
   * from a success.
   * A toggle the server pinned (a district below the plan floor for private
   * content) stayed switched on screen; a delete the server rejected left the
   * section gone until reload. The snapshot is taken from the state at call
   * time and restored wholesale, so a failure cannot leave half a change.
   */
  const withRollback = async (
    snapshot: Meeting,
    write: () => Promise<unknown>
  ): Promise<boolean> => {
    try {
      await write();
      setSaveError(null);
      // Every prefetched item payload carries the whole outline; one fetched
      // before this write would hand the quick view the pre-edit titles.
      clearItemEditCache();
      return true;
    } catch (err) {
      setMeeting(snapshot);
      setSaveError(saveFailureMessage(err));
      return false;
    }
  };

  /**
   * Change fields on one section on screen and save them, restoring the agenda
   * if the save fails. The common case for every per-section toggle and edit.
   */
  const patchSection = async (sectionId: string, patch: UpdateSection) => {
    const snapshot = meeting;
    setMeeting((prev) => ({
      ...prev,
      sections: prev.sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)),
    }));
    await withRollback(snapshot, () => api.sections.update(meeting.id, sectionId, patch));
  };

  /** The reorder payload for a renumbered agenda: order plus the new titles. */
  const reorderPayload = (list: Meeting["sections"]) =>
    list.map((s) => ({
      id: s.id,
      sortOrder: s.sortOrder,
      title: s.title,
      items: s.items.map((i) => ({ id: i.id, title: i.title, sortOrder: i.sortOrder })),
    }));

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = meeting.sections.findIndex((s) => s.id === active.id);
    const newIndex = meeting.sections.findIndex((s) => s.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const snapshot = meeting;
    const newSections = renumberTitles(arrayMove(meeting.sections, oldIndex, newIndex));

    setMeeting({ ...meeting, sections: newSections });

    // Order and every renumbered title in one request. This was a bulk reorder
    // followed by a PUT per section and per item, awaited in sequence — around
    // sixty serial round trips on a ten-section agenda, and two quick drags
    // interleaved their loops and raced.
    await withRollback(snapshot, () =>
      api.sections.reorder(meeting.id, reorderPayload(newSections))
    );
  };

  // Detail saves run one at a time and each sends the details as they are when
  // it RUNS. Every field saves on blur with the whole record, and a title or
  // date change is slower on the server (it renames the Drive folder first),
  // so two unordered saves could land oldest-last and put back a field the
  // user had just changed.
  const latestMeetingRef = useRef(meeting);
  // Render-time write, the same latest-ref pattern as saveMeetingDetailsRef
  // below: the only reader is an async save that runs after commit.
  latestMeetingRef.current = meeting;
  const detailsSaveChainRef = useRef<Promise<unknown>>(Promise.resolve());

  // Not notice, so not locked once published, and saved on its own rather than
  // through saveMeetingDetails (which skips a write when the notice fields are
  // unchanged). Optimistic, rolled back if the PUT fails.
  const setMotionsInNotes = async (next: boolean) => {
    if (committeeSaving) return;
    setCommitteeSaving(true);
    setCommitteeError(null);
    setMeeting((m) => ({ ...m, motionsInNotes: next }));
    try {
      await api.meetings.update(meeting.id, { motionsInNotes: next });
    } catch (err) {
      setMeeting((m) => ({ ...m, motionsInNotes: !next }));
      setCommitteeError(
        `Couldn't save the Committee meeting setting, so it was put back. ${saveFailureMessage(err)}`,
      );
    } finally {
      setCommitteeSaving(false);
    }
  };

  /** Resolves true when the details are saved (or already were). */
  const saveMeetingDetails = (): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const m = latestMeetingRef.current;
      const snapshot = meetingDetails(m);
      // Every field in this tile saves on blur, and the back/close controls save
      // again on the way out — so simply opening an agenda and closing it wrote
      // the meeting back unchanged, on the click the user is waiting out. Tab
      // through the fields without typing and each one did it too.
      if (snapshot === savedDetailsRef.current) return true;
      try {
        await api.meetings.update(m.id, {
          title: m.title,
          type: m.type,
          date: m.date,
          time: m.time,
          location: m.location,
        });
        savedDetailsRef.current = snapshot;
        setDetailsError(null);
        // The dashboard, the archive and the viewer all render these fields.
        rememberMeetingDate(m.id, m.date);
        return true;
      } catch (err) {
        // The fields keep what was typed and the next blur retries, so the
        // reason is shown where the edit was made rather than put back.
        console.error("[/api/meetings] details save failed:", err);
        setDetailsError(`These details aren't saved yet. ${saveFailureMessage(err)}`);
        return false;
      }
    };
    const next = detailsSaveChainRef.current.then(run, run);
    detailsSaveChainRef.current = next;
    return next;
  };

  // Done saves what is still unsaved and closes only if that worked, so a
  // failed title or date save is seen here instead of looking saved.
  const finishDetails = useAsyncAction(async () => {
    if (await saveMeetingDetails()) {
      setCommitteeError(null);
      setEditDetailsModalOpen(false);
    }
  });

  // Publish the outline for the shared Agenda / AI Review edge tabs (mounted
  // in meetings/[id]/layout). currentItemId is null here — nothing in the
  // list is "open"; picking a row navigates into the item editor.
  const quickNavSections = useMemo((): QuickNavSection[] => {
    const structureFrozen = isNoticeFrozen(meeting.status);
    const sessionUser = user ? { id: user.id, role: user.role } : null;
    const sections = isAdminOrAbove
      ? meeting.sections
      : meeting.sections.filter((s) => !s.isPrivate);
    return sections.map((s) => ({
      id: s.id,
      title: s.title,
      isPrivate: s.isPrivate,
      canAddItem: !structureFrozen && canCreateItem(sessionUser, s.isPrivate),
      items: s.items.map((i) => ({ id: i.id, title: i.title })),
    }));
  }, [meeting.sections, meeting.status, isAdminOrAbove, user]);

  const saveMeetingDetailsRef = useRef(saveMeetingDetails);
  // The latest-ref pattern, kept deliberately as a render-time write: it lets
  // `flushQuickNav` below hold a stable identity (`[]` deps) while still
  // calling the newest `saveMeetingDetails`, which is what keeps the large
  // `quickNavState` memo underneath from recomputing on every render.
  // Syncing it in an effect instead makes the React Compiler bail out of that
  // memo entirely ("Existing memoization could not be preserved"), which costs
  // more than this rule protects: the only reader is an async flush that runs
  // long after commit, so there is no torn read to guard against.
  //
  // react-hooks/refs no longer reports this write, so the disable comment that
  // used to sit here has gone with it — an unused directive is itself a lint
  // warning. If a later plugin version flags it again, restore
  // `eslint-disable-next-line react-hooks/refs` rather than rewriting the
  // pattern; the reasoning above is why.
  saveMeetingDetailsRef.current = saveMeetingDetails;
  const flushQuickNav = useCallback(async () => {
    await saveMeetingDetailsRef.current();
    flushTenantDataMutations();
  }, []);

  const quickNavState = useMemo(
    () => ({
      meetingId: meeting.id,
      meetingDate: meeting.date,
      prefix,
      sections: quickNavSections,
      currentItemId: null,
      qualityReviewAvailable,
    }),
    [
      meeting.id,
      meeting.date,
      prefix,
      quickNavSections,
      qualityReviewAvailable,
    ],
  );
  useRegisterQuickNav(quickNavState, flushQuickNav);

  // Quick-view "+" opens the same wizard as the section Add Item
  // button. When the click happens on this page, the handler runs in place;
  // when it navigates here from an item editor, the section id arrives via
  // the one-shot handoff.
  const setAddItemHandler = useQuickNav()?.setAddItemHandler;
  useEffect(() => {
    if (!setAddItemHandler) return;
    setAddItemHandler((sectionId) => setWizardSectionId(sectionId));
    return () => setAddItemHandler(null);
  }, [setAddItemHandler]);
  useEffect(() => {
    const sectionId = takeAddItemSection(meeting.id);
    if (sectionId !== null) setWizardSectionId(sectionId);
  }, [meeting.id]);

  // Quick-view section title: accordion to that section and center it. Every
  // other section closes so the scroll target is unambiguous. Same two routes
  // as the "+": in place from here, or the one-shot handoff from an item editor.
  const [focusSectionId, setFocusSectionId] = useState<{ id: string; n: number } | null>(null);
  const focusSection = useCallback((sectionId: string) => {
    setCollapsedSections(() => {
      const next = new Set<string>();
      for (const s of meeting.sections) {
        if (s.id !== sectionId) next.add(s.id);
      }
      return next;
    });
    setFocusSectionId((prev) => ({ id: sectionId, n: (prev?.n ?? 0) + 1 }));
  }, [meeting.sections]);
  const setFocusSectionHandler = useQuickNav()?.setFocusSectionHandler;
  useEffect(() => {
    if (!setFocusSectionHandler) return;
    setFocusSectionHandler(focusSection);
    return () => setFocusSectionHandler(null);
  }, [setFocusSectionHandler, focusSection]);
  useEffect(() => {
    const sectionId = takeFocusSection(meeting.id);
    if (sectionId !== null) focusSection(sectionId);
  }, [meeting.id, focusSection]);
  useEffect(() => {
    if (!focusSectionId) return;
    // Wait for the section to finish opening — its height is still changing for
    // a few frames after the state flips — then scroll once to where it ends up.
    let frame = 0;
    let lastHeight = -1;
    let steady = 0;
    let frames = 0;
    const find = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-section-id]")).find(
        (node) => node.dataset.sectionId === focusSectionId.id,
      );
    const scrollToSection = (el: HTMLElement) => {
      const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth";
      const rect = el.getBoundingClientRect();
      if (rect.height > window.innerHeight * 0.7) {
        // An open section taller than most of the screen cannot be centered
        // and still show its title, so put the title a quarter of the way down.
        window.scrollBy({ top: rect.top - window.innerHeight * 0.25, behavior });
      } else {
        el.scrollIntoView({ block: "center", behavior });
      }
    };
    const tick = () => {
      frames += 1;
      const el = find();
      if (el) {
        const height = el.getBoundingClientRect().height;
        steady = height === lastHeight ? steady + 1 : 0;
        lastHeight = height;
        if (steady >= 4 || frames > 60) return scrollToSection(el);
      } else if (frames > 60) {
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [focusSectionId]);

  // Same header actions as the edit tile — published so quick-view can mirror
  // Details / View / Print / Tools without owning those modals itself.
  const toolsBridge = useMemo((): QuickNavToolsBridge | null => {
    const statusOptions: StatusOption[] = [
      {
        key: "DRAFT",
        label: "Draft",
        color: "var(--warning)",
        action:
          meeting.status === "REVIEW" ? () => setShowMoveToDraftModal(true)
          : meeting.status === "PUBLISHED" ? () => setShowUnpublishModal(true)
          : null,
      },
      {
        key: "REVIEW",
        label: "Review",
        color: "var(--info)",
        action:
          (meeting.status === "DRAFT" && toolFlags.showMoveToReview) || meeting.status === "PUBLISHED"
            ? () => setShowMoveToReviewModal(true)
            : null,
      },
      {
        key: "PUBLISHED",
        label: "Publish",
        color: "var(--success)",
        action:
          meeting.status === "DRAFT" || meeting.status === "REVIEW"
            ? () => setShowPublishModal(true)
            : null,
      },
    ];
    return {
      viewHref: `${prefix}/meetings/${meeting.id}`,
      onOpenDetails: isSuperuser ? () => setEditDetailsModalOpen(true) : null,
      print: {
        meetingId: meeting.id,
        isAdminOrAbove,
        showSummaryPdf:
          isSuperuser && toolFlags.aiItemSummaryEnabled && toolFlags.showSummary,
        hasApprovedMinutes,
        onSelectPacket: setPacketMode,
        onOpen: () => prefetchPacketOptions(meeting.id),
      },
      panelClass: menuPanelClass,
      isSuperuser,
      isAdminOrAbove,
      toolsMenu: isSuperuser
        ? {
            meeting,
            setMeeting,
            statusOptions,
            flags: toolFlags,
            onUploadMinutes: () => setShowMinutesUpload(true),
            onDeleteMeeting: () => setShowDeleteModal(true),
          }
        : null,
    };
  }, [
    prefix,
    meeting,
    isSuperuser,
    isAdminOrAbove,
    toolFlags,
    hasApprovedMinutes,
    menuPanelClass,
    prefetchPacketOptions,
  ]);
  useRegisterQuickNavTools(toolsBridge);

  // One create at a time. The button used to stay live while the POST and the
  // reorder that follows it were in flight, so a double-click made two sections.
  // The ref refuses the second click in the same tick; the state is what the
  // button reads to show it is working.
  const sectionCreateInFlight = useRef(false);
  const [creatingSection, setCreatingSection] = useState(false);

  const addSectionAt = async (position: number) => {
    if (sectionCreateInFlight.current) return;
    sectionCreateInFlight.current = true;
    setCreatingSection(true);
    try {
      await insertSectionAt(position);
    } finally {
      sectionCreateInFlight.current = false;
      setCreatingSection(false);
    }
  };

  const insertSectionAt = async (position: number) => {
    const snapshot = meeting;
    let created: Section;
    try {
      created = await api.sections.create(meeting.id, {
        meetingId: meeting.id,
        title: `${position + 1}. New Section`,
        sortOrder: position + 1,
        isPrivate: false,
      });
    } catch (err) {
      // The failure branch used to insert a local section with a `s-new-…` id
      // that exists nowhere on the server, so every later edit to it 404ed and
      // it vanished on reload. Say the create failed instead.
      setSaveError(saveFailureMessage(err));
      return;
    }

    // Renumber from the state as it is NOW, not from the `meeting` captured
    // before the create round trip. That snapshot was a second or so stale, so
    // a description typed or an item added while the request was in flight was
    // silently thrown away when it resolved.
    const latest = meetingRef.current;
    const updated = [...latest.sections];
    updated.splice(position, 0, { ...created, items: created.items || [] });
    const renumbered = renumberTitles(updated);
    setMeeting({ ...latest, sections: renumbered });

    await withRollback(snapshot, () =>
      api.sections.reorder(meeting.id, reorderPayload(renumbered))
    );
  };

  const renameSection = (sectionId: string, title: string) =>
    patchSection(sectionId, { title });

  const reorderItems = async (sectionId: string, activeId: string, overId: string) => {
    const section = meeting.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const oldIndex = section.items.findIndex((i) => i.id === activeId);
    const newIndex = section.items.findIndex((i) => i.id === overId);
    if (oldIndex === -1 || newIndex === -1) return;

    const newItems = arrayMove(section.items, oldIndex, newIndex).map((item, idx) => ({
      ...item,
      sortOrder: idx + 1,
      title: `${toAlpha(idx)}. ${splitTitle(item.title).name}`,
    }));

    const snapshot = meeting;
    const nextSections = meeting.sections.map((s) =>
      s.id === sectionId ? { ...s, items: newItems } : s
    );
    setMeeting({ ...meeting, sections: nextSections });

    // One request instead of a PUT per item in the section.
    await withRollback(snapshot, () =>
      api.sections.reorder(
        meeting.id,
        reorderPayload(nextSections.filter((s) => s.id === sectionId))
      )
    );
  };

  const updateSectionDescription = (sectionId: string, description: string) =>
    patchSection(sectionId, { description });

  // Throws with the reason on any failure: SectionTextEditModal prints it next
  // to the Generate button (a null used to look like "finished, no result").
  const generateSectionMotion = async (sectionId: string): Promise<string | null> => {
    let res: Response;
    try {
      res = await fetch(`${prefix}/api/meetings/${meeting.id}/sections/${sectionId}/generate-consent-action`, { method: "POST" });
    } catch (err) {
      console.error("[/api/sections/generate-consent-action] failed:", err);
      throw new Error(STATUS_NETWORK_ERROR);
    }
    if (!res.ok) {
      throw new Error(await refusalReason(res, "Couldn't generate a recommended action. Try again."));
    }
    markTenantDataMutated();
    const json = await res.json().catch(() => null);
    const text: string | null = json?.data?.description ?? null;
    if (text) {
      setMeeting((prev) => ({
        ...prev,
        sections: prev.sections.map((s) =>
          s.id === sectionId ? { ...s, motion: text } : s
        ),
      }));
    }
    return text;
  };

  const updateSectionMotion = async (sectionId: string, motionText: string) => {
    const clearing = !motionText;
    // Same optimistic write + rollback + banner as every other section edit.
    await patchSection(sectionId, {
      motion: motionText,
      ...(clearing ? { motionIsReady: false } : {}),
    });
  };

  const updateSectionMotionIsReady = (sectionId: string, motionIsReady: boolean) =>
    patchSection(sectionId, { motionIsReady });

  const updateSectionMotionSortOrder = (sectionId: string, motionSortOrder: number) =>
    patchSection(sectionId, { motionSortOrder });

  const updateSectionDescriptionIsReady = (sectionId: string, descriptionIsReady: boolean) =>
    patchSection(sectionId, { descriptionIsReady });

  const updateSectionDescriptionIsPrivate = (sectionId: string, descriptionIsPrivate: boolean) =>
    patchSection(sectionId, { descriptionIsPrivate });

  const removeSection = async (sectionId: string) => {
    const snapshot = meeting;
    const remaining = renumberTitles(meeting.sections.filter((s) => s.id !== sectionId));
    setMeeting({ ...meeting, sections: remaining });
    await withRollback(snapshot, async () => {
      await api.sections.delete(meeting.id, sectionId);
      // One request for the renumber, rather than a PUT per surviving section
      // and per item below it.
      if (remaining.length > 0) {
        await api.sections.reorder(meeting.id, reorderPayload(remaining));
      }
    });
  };

  const toggleSectionPrivate = async (sectionId: string) => {
    const snapshot = meeting;
    const section = meeting.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const newPrivate = !section.isPrivate;
    setMeeting({
      ...meeting,
      sections: meeting.sections.map((s) =>
        s.id === sectionId ? { ...s, isPrivate: newPrivate } : s
      ),
    });
    await withRollback(snapshot, () => api.sections.update(meeting.id, sectionId, { isPrivate: newPrivate }));
  };

  const toggleItemPrivate = async (sectionId: string, itemId: string) => {
    const snapshot = meeting;
    const section = meeting.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const item = section.items.find((i) => i.id === itemId);
    if (!item) return;
    const newPrivate = !item.isPrivate;
    setMeeting({
      ...meeting,
      sections: meeting.sections.map((s) =>
        s.id === sectionId
          ? { ...s, items: s.items.map((i) => i.id === itemId ? { ...i, isPrivate: newPrivate } : i) }
          : s
      ),
    });
    await withRollback(snapshot, () => api.items.update(meeting.id, sectionId, itemId, { isPrivate: newPrivate }));
  };

  const onWizardItemCreated = (item: AgendaItem, sectionId: string) => {
    setMeeting((prev) => ({
      ...prev,
      sections: prev.sections.map((s) =>
        s.id === sectionId ? { ...s, items: [...s.items, item] } : s
      ),
    }));
  };

  const removeItem = async (sectionId: string, itemId: string) => {
    const relettered = meeting.sections.map((s) => {
      if (s.id !== sectionId) return s;
      const remaining = s.items.filter((i) => i.id !== itemId).map((item, idx) => ({
        ...item,
        title: `${toAlpha(idx)}. ${splitTitle(item.title).name}`,
      }));
      return { ...s, items: remaining };
    });
    const snapshot = meeting;
    setMeeting({ ...meeting, sections: relettered });
    // The DELETE route re-letters the survivors itself (renumberSectionItems,
    // in the same transaction). A follow-up reorder call used to do it again;
    // that route is SUPERUSER-only for sections, and when it refused, the
    // rollback put an item the server had already deleted back on screen.
    await withRollback(snapshot, () => api.items.delete(meeting.id, sectionId, itemId));
  };

  /**
   * Local-state half of the drag-to-move flow, applied once the API call
   * below has returned the moved item (already re-lettered by the route for
   * its new position). Mirrors removeItem's re-lettering of the section an
   * item leaves — the route re-letters the source section server-side too,
   * but only returns the moved item itself, so the remaining source items'
   * titles have to be recomputed here rather than trusted from the response.
   * The destination section needs no re-lettering: the route always appends
   * the moved item after the destination's existing items, so its own new
   * letter is the only one that changed there.
   */
  const applyItemMove = (movedItem: AgendaItem, sourceSectionId: string) => {
    setMeeting((prev) => ({
      ...prev,
      sections: prev.sections.map((s) => {
        if (s.id === sourceSectionId) {
          const remaining = s.items
            .filter((i) => i.id !== movedItem.id)
            .map((item, idx) => ({
              ...item,
              title: `${toAlpha(idx)}. ${splitTitle(item.title).name}`,
            }));
          return { ...s, items: remaining };
        }
        if (s.id === movedItem.sectionId) {
          return { ...s, items: [...s.items, movedItem] };
        }
        return s;
      }),
    }));
  };

  const handleConfirmMoveItem = async () => {
    if (!moveRequest || !moveTargetSectionId) return;
    setMovingItem(true);
    setMoveError(null);
    try {
      const updated = await api.items.update(
        meeting.id,
        moveRequest.sourceSectionId,
        moveRequest.itemId,
        { sectionId: moveTargetSectionId }
      );
      applyItemMove(updated, moveRequest.sourceSectionId);
      clearItemEditCache();
      setMoveRequest(null);
      setMoveTargetSectionId(null);
    } catch (err) {
      console.error("[meeting-builder-client] failed to move item:", err);
      setMoveError("Couldn't move the item. Try again.");
    } finally {
      setMovingItem(false);
    }
  };

  const advanceItemStatus = async (sectionId: string, itemId: string, newStatus: ItemStatus) => {
    const snapshot = meeting;

    setMeeting({
      ...meeting,
      sections: meeting.sections.map((s) =>
        s.id === sectionId
          ? {
              ...s,
              items: s.items.map((i) =>
                i.id === itemId ? { ...i, status: newStatus } : i
              ),
            }
          : s
      ),
    });
    await withRollback(snapshot, () => api.items.update(meeting.id, sectionId, itemId, { status: newStatus }));
  };

  /**
   * Leaving the editor, for both the header's back arrow and its close button.
   *
   * The details form autosaves on blur, but a click straight from a focused
   * field onto one of those tiles leaves the pending write unsent, so it is
   * flushed first. `flushTenantDataMutations` is what makes the
   * server-rendered dashboard show this meeting's current state rather than a
   * cached one — see handleDeleteMeeting.
   */
  const leaveToDashboard = async () => {
    await saveMeetingDetails();
    flushTenantDataMutations();
    router.push(`${prefix}/dashboard`);
  };

  /**
   * Meeting status, and the three transitions out of it.
   *
   * Hoisted out of the hero tile's IIFE because the sticky header renders
   * ABOVE that tile and carries the same Tools menu once the hero has scrolled
   * behind it — two call sites, so this can no longer be local to one of them.
   * Each status routes through its existing confirmation flow; a null action
   * means that transition is unreachable from here.
   */
  const statusMeta = {
    PUBLISHED: { label: "Published", variant: "success" },
    REVIEW: { label: "Review", variant: "info" },
    DRAFT: { label: "Draft", variant: "warning" },
  } as const;
  const current = statusMeta[meeting.status as keyof typeof statusMeta] ?? statusMeta.DRAFT;
  const statusOptions: StatusOption[] = [
    {
      key: "DRAFT",
      label: "Draft",
      color: "var(--warning)",
      action:
        meeting.status === "REVIEW" ? () => setShowMoveToDraftModal(true)
        : meeting.status === "PUBLISHED" ? () => setShowUnpublishModal(true)
        : null,
    },
    {
      key: "REVIEW",
      label: "Review",
      color: "var(--info)",
      action:
        (meeting.status === "DRAFT" && toolFlags.showMoveToReview) || meeting.status === "PUBLISHED"
          ? () => setShowMoveToReviewModal(true)
          : null,
    },
    {
      key: "PUBLISHED",
      label: "Publish",
      color: "var(--success)",
      action:
        meeting.status === "DRAFT" || meeting.status === "REVIEW"
          ? () => setShowPublishModal(true)
          : null,
    },
  ];

  // The Details dialog shows its own failures; once it is closed they surface
  // here so an unsaved title or date is never silent.
  const bannerError =
    saveError ?? (editDetailsModalOpen ? null : detailsError ?? committeeError);

  const statusCopy = statusNotice
    ? statusNoticeCopy(statusNotice.kind, statusNotice.meetingTitle, statusNotice.phase)
    : null;

  return (
    <ContentReveal
      data-content-column
      /* No top padding: it lives on the sticky header instead, so the gap
         above the title scrolls under the header rather than leaving a bare
         strip above it. */
      className="max-w-5xl mx-auto px-4 md:px-6 pb-6 md:pb-10"
    >
      {/* A write the server refused. Every handler here is optimistic, so
          without this the agenda silently kept a change that was never saved. */}
      {bannerError && (
        <div
          ref={saveErrorRef}
          role="alert"
          className="mb-4 rounded-lg px-4 py-3 flex items-start justify-between gap-3"
          style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.9375rem" }}
        >
          <span>{bannerError}</span>
          <button
            type="button"
            onClick={() => {
              setSaveError(null);
              setDetailsError(null);
              setCommitteeError(null);
            }}
            aria-label="Dismiss"
            style={{ color: "var(--danger)", fontWeight: 600, lineHeight: 1 }}
          >
            ×
          </button>
        </div>
      )}
      {/* The shared editor header — same component, same row and same tiles as
          item edit and draft minutes. Back and close are on every editor's
          header; the hero tile's controls stay on the hero.

          Once the hero has gone behind this block its controls come up here —
          the meeting's date tile, Details, View, Tools and Print — so the page
          is never without them, and Print is not shown twice while the hero's
          own is on screen. They are rendered only while the hero
          is hidden, which is also what keeps their `data-tour` anchors
          unambiguous: the tour's targets stay on the hero, which is where a
          tour starts. */}
      <EditorHeader
        innerRef={headerRef}
        className="mb-8"
        title="Edit Agenda"
        backLabel="Back to dashboard"
        closeLabel="Back to dashboard"
        onLeave={leaveToDashboard}
        onLeaveIntent={() => router.prefetch(`${prefix}/dashboard`)}
        actions={
          <>
            {heroHidden && (
              <>
                <MeetingDateTile date={meeting.date} meetingTitle={meeting.title} />
                {isSuperuser && (
                  <button
                    type="button"
                    aria-label="Meeting details"
                    title="Meeting details"
                    className={cn(
                      CHROME_BUTTON_CLASS,
                      CHROME_LABELED_CLASS,
                      "bg-primary-200 text-primary-900 hover:bg-primary-300",
                    )}
                    onClick={() => setEditDetailsModalOpen(true)}
                  >
                    <Pencil className="size-5" strokeWidth={1.75} />
                    <ChromeLabel>Details</ChromeLabel>
                  </button>
                )}
                <Link
                  href={`${prefix}/meetings/${meeting.id}`}
                  aria-label="View agenda"
                  title="View agenda"
                  className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS)}
                  style={CHROME_BUTTON_STYLE}
                  onClick={() =>
                    markViewerReturn(meeting.id, `${prefix}/meetings/${meeting.id}/edit`)
                  }
                >
                  <Eye className="size-5" strokeWidth={1.75} />
                  <ChromeLabel>View</ChromeLabel>
                </Link>
                {isSuperuser && (
                  <MeetingActionsMenu
                    open={showHeaderActionsMenu}
                    onOpenChange={(o) => {
                      setShowHeaderActionsMenu(o);
                      if (o) setShowHeaderPrintMenu(false);
                    }}
                    meeting={meeting}
                    setMeeting={setMeeting}
                    statusOptions={statusOptions}
                    flags={toolFlags}
                    isSuperuser={isSuperuser}
                    isAdminOrAbove={isAdminOrAbove}
                    onUploadMinutes={() => setShowMinutesUpload(true)}
                    onDeleteMeeting={() => setShowDeleteModal(true)}
                    triggerClass={menuTriggerTileClass}
                    panelClass={menuPanelClass}
                    menuAlign="end"
                    customTrigger={
                      <button
                        type="button"
                        aria-label="Meeting tools"
                        title="Meeting tools"
                        className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS)}
                        style={CHROME_BUTTON_STYLE}
                      >
                        <ToolsGearIcon className="size-5" strokeWidth={1.75} />
                        <ChromeLabel>Tools</ChromeLabel>
                      </button>
                    }
                  />
                )}
                <MeetingPrintMenu
                  open={showHeaderPrintMenu}
                  onOpenChange={(o) => {
                    setShowHeaderPrintMenu(o);
                    if (o) {
                      setShowHeaderActionsMenu(false);
                      prefetchPacketOptions(meeting.id);
                    }
                  }}
                  meetingId={meeting.id}
                  isAdminOrAbove={isAdminOrAbove}
                  showSummaryPdf={
                    isSuperuser && toolFlags.aiItemSummaryEnabled && toolFlags.showSummary
                  }
                  hasApprovedMinutes={hasApprovedMinutes}
                  onSelectPacket={setPacketMode}
                  triggerClass={menuTriggerTileClass}
                  panelClass={menuPanelClass}
                  menuAlign="end"
                  customTrigger={
                    <button
                      type="button"
                      aria-label="Print agenda"
                      title="Print agenda"
                      className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS)}
                      style={CHROME_BUTTON_STYLE}
                    >
                      <Printer className="size-5" strokeWidth={1.75} />
                      <ChromeLabel>Print</ChromeLabel>
                    </button>
                  }
                />
              </>
            )}
          </>
        }
      />
      {(() => {
        const d = new Date(meeting.date + "T00:00:00");
        const dateParts = {
          month: d.toLocaleDateString("en-US", { month: "short" }).toUpperCase(),
          day: d.getDate().toString().padStart(2, "0"),
          dayOfWeek: d.toLocaleDateString("en-US", { weekday: "long" }),
        };
        const viewLabel = "View";
        return (
      <div>
      <div
        ref={heroRef}
        data-tour="edit-meeting-tile"
        className="mb-8 rounded-lg overflow-visible relative bg-card shadow-md"
      >
        {/* Date header — mobile only */}
        <div className="md:hidden w-full px-5 py-2.5 rounded-t-lg bg-primary-900 text-white">
          <span className="text-sm font-bold uppercase tracking-wide">
            {dateParts.dayOfWeek.slice(0, 3)}, {dateParts.month} {dateParts.day}
          </span>
        </div>
        <div className="flex items-stretch">
          {/* Date block — desktop only. Same 104px stack and ink as the
              dashboard Next-meeting date column. */}
          <div className="hidden md:flex w-[104px] shrink-0 flex-col items-center justify-center self-stretch rounded-l-lg bg-primary-900 text-center text-white">
            <p className={cn(MEETING_TILE_DATE_CAPTION, "text-white/70")}>
              {dateParts.month}
            </p>
            <p className={MEETING_TILE_DAY}>
              {dateParts.day}
            </p>
            <p className={cn(MEETING_TILE_DATE_CAPTION, "text-white/65")}>
              {dateParts.dayOfWeek.slice(0, 3)}
            </p>
          </div>

          {/* Edit Details + View Agenda squares — desktop only. */}
          <div className="hidden md:flex shrink-0 items-center gap-2 py-5 pl-5">
            {isSuperuser && (
              <Button
                variant="tonal"
                size="tile"
                onClick={() => setEditDetailsModalOpen(true)}
                aria-label="Meeting details"
                data-tour="edit-details"
              >
                <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                <span className={MEETING_TILE_LABEL}>
                  Details
                </span>
              </Button>
            )}
            <Button variant="soft" size="tile" asChild aria-label={`${viewLabel} agenda`}>
              <Link
                href={`${prefix}/meetings/${meeting.id}`}
                onClick={() =>
                  markViewerReturn(meeting.id, `${prefix}/meetings/${meeting.id}/edit`)
                }
              >
                <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                <span className={MEETING_TILE_LABEL}>
                  {viewLabel}
                </span>
              </Link>
            </Button>
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0 flex flex-col md:flex-row md:flex-wrap md:items-center gap-4 px-4 py-4 md:px-5 md:py-5">
            <div className={cn(MEETING_TILE_INFO, "flex-1")}>
                <span className={cn(MEETING_TILE_TITLE, "block truncate")}>
                  {meeting.title}
                </span>
                <span className={cn("inline-flex items-center gap-1.5", MEETING_TILE_DETAILS)}>
                  <Clock className="size-4 shrink-0" strokeWidth={1.5} />
                  {meeting.time || <span style={{ opacity: 0.35 }}>—</span>}
                  {isSuperuser ? (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label="Change meeting status"
                          className={cn(
                            badgeVariants({ variant: current.variant }),
                            "cursor-pointer font-semibold uppercase tracking-wider transition-opacity hover:opacity-80 focus:outline-none"
                          )}
                        >
                          {current.label}
                          <ChevronDown className="w-3 h-3" strokeWidth={2.5} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="min-w-[11rem] border-border/50">
                        <DropdownMenuLabel className="font-bold uppercase tracking-widest text-[0.6875rem] text-muted-foreground">
                          Meeting Status
                        </DropdownMenuLabel>
                        {statusOptions.map(({ key, label, color, action }) => {
                          const isCurrent = meeting.status === key;
                          return (
                            <DropdownMenuItem
                              key={key}
                              disabled={isCurrent || !action}
                              onSelect={() => {
                                action?.();
                              }}
                              className="gap-2 cursor-pointer"
                            >
                              <span style={{ width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0 }} />
                              <span className="text-sm text-foreground" style={{ color: isCurrent ? color : undefined, fontWeight: isCurrent ? 600 : 400 }}>{label}</span>
                              {isCurrent && <span className="ml-auto text-[0.625rem] font-normal normal-case tracking-normal opacity-60">current</span>}
                            </DropdownMenuItem>
                          );
                        })}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Badge variant={current.variant} className="font-semibold uppercase tracking-wider">
                      {current.label}
                    </Badge>
                  )}
                </span>
                <span className={cn("flex min-w-0 items-center gap-1", MEETING_TILE_DETAILS)}>
                  <MapPin className="size-4 shrink-0" strokeWidth={1.5} />
                  {meeting.location ? (
                    <span className="truncate" title={meeting.location}>{meeting.location}</span>
                  ) : (
                    <span style={{ opacity: 0.35 }}>—</span>
                  )}
                </span>
            </div>

            {/* Actions — mobile: 2×2 grid; desktop: Tools + Print squares */}
            <div
              className="w-full shrink-0 grid grid-cols-2 gap-2 md:flex md:w-auto md:items-center md:gap-2"
              data-tour="edit-actions"
            >
              {isSuperuser && (
                <Button
                  type="button"
                  variant="tonal"
                  onClick={() => setEditDetailsModalOpen(true)}
                  data-tour="edit-details"
                  className="md:hidden min-w-0 w-full transition-transform active:scale-[0.97]"
                >
                  <Pencil className="size-4 shrink-0" strokeWidth={1.75} />
                  Details
                </Button>
              )}
              <Button
                variant="soft"
                asChild
                className={`md:hidden min-w-0 w-full transition-transform active:scale-[0.97]${isSuperuser ? "" : " col-span-2"}`}
              >
                <Link
                  href={`${prefix}/meetings/${meeting.id}`}
                  onClick={() =>
                    markViewerReturn(meeting.id, `${prefix}/meetings/${meeting.id}/edit`)
                  }
                >
                  <Eye className="size-4 shrink-0" strokeWidth={1.75} />
                  View
                </Link>
              </Button>
              {isSuperuser && (
                <MeetingActionsMenu
                  open={showActionsMenu}
                  onOpenChange={(o) => { setShowActionsMenu(o); if (o) setShowPrintMenu(false); }}
                  meeting={meeting}
                  setMeeting={setMeeting}
                  statusOptions={statusOptions}
                  flags={toolFlags}
                  isSuperuser={isSuperuser}
                  isAdminOrAbove={isAdminOrAbove}
                  onUploadMinutes={() => setShowMinutesUpload(true)}
                  onDeleteMeeting={() => setShowDeleteModal(true)}
                  triggerClass={menuTriggerTileClass}
                  panelClass={menuPanelClass}
                />
              )}
              <MeetingPrintMenu
                open={showPrintMenu}
                onOpenChange={(o) => {
                  setShowPrintMenu(o);
                  if (o) { setShowActionsMenu(false); prefetchPacketOptions(meeting.id); }
                }}
                meetingId={meeting.id}
                isAdminOrAbove={isAdminOrAbove}
                showSummaryPdf={
                  isSuperuser && toolFlags.aiItemSummaryEnabled && toolFlags.showSummary
                }
                hasApprovedMinutes={hasApprovedMinutes}
                onSelectPacket={setPacketMode}
                triggerClass={menuTriggerTileClass}
                panelClass={menuPanelClass}
              />
            </div>
          </div>
        </div>
      </div>
      </div>
        );
      })()}

      {noticeLocked && (
        <PublishedFreezeBanner
          scope="meeting"
          status={meeting.status}
          onUnpublish={isSuperuser ? () => setShowUnpublishModal(true) : undefined}
          icon={<Lock className="size-8" aria-hidden />}
          collapsible
          // The public-release countdown heads the notice here, where the
          // dashboard tucks it under the meeting tile.
          countdown={embargoFor(meeting)}
          className="border-0"
        />
      )}

      <DndContext id="dnd-sections" sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={meeting.sections.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-3">
            {(isAdminOrAbove || role === "STAFF") && (
              <div className="flex flex-col gap-3 pt-3" data-tour="edit-sections-toolbar">
                {/* Search bar + Add Item on the same row. Search stays mounted in
                    reorder mode but disabled + dimmed so the heading row below
                    doesn't shift position. */}
                {(() => {
                  const showSearch = isProEnabled && !!AgendaSearchBar;
                  const showAddItem = isProEnabled && !noticeLocked;
                  return (
                    <div className={showSearch && showAddItem ? "flex flex-col gap-2 md:grid md:grid-cols-2 md:items-stretch md:gap-3" : "flex items-stretch gap-3"}>
                      {showSearch && AgendaSearchBar && (
                        <div
                          data-tour="edit-search"
                          className="min-w-0 flex-1"
                          aria-hidden={reorderingSections ? "true" : undefined}
                          style={reorderingSections ? { opacity: 0.4, pointerEvents: "none", userSelect: "none" } : undefined}
                        >
                          <AgendaSearchBar value={searchQuery} onChange={setSearchQuery} />
                        </div>
                      )}
                      {showAddItem && (
                        <Button
                          data-tour="edit-add-item"
                          onClick={() => setWizardSectionId("")}
                          disabled={reorderingSections}
                          className={`h-auto rounded-lg px-4 py-3 text-base md:px-5 md:py-3.5 ${showSearch ? "" : "ml-auto shrink-0"}`}
                        >
                          <Plus className="w-5 h-5" strokeWidth={2.5} />
                          Add Item
                        </Button>
                      )}
                    </div>
                  );
                })()}
                {!reorderingSections && normalizedSearch && filteredSections.length === 0 && (
                  <div
                    className="text-sm px-1 text-muted-foreground"
                    style={{ fontFamily: "var(--font-display)" }}
                  >
                    No agenda items match &ldquo;{searchQuery}&rdquo;.
                  </div>
                )}
                {isSuperuser && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-2 min-h-12" data-tour="edit-construction">
                    {(() => {
                      const allCollapsed = meeting.sections.every((s) => collapsedSections.has(s.id));
                      const canReorder = !normalizedSearch && !noticeLocked;
                      return (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            data-tour-click="edit-expand-all"
                            disabled={reorderingSections}
                            onClick={() => {
                              if (allCollapsed) {
                                setCollapsedSections(new Set());
                              } else {
                                setCollapsedSections(new Set(meeting.sections.map((s) => s.id)));
                              }
                            }}
                            className={cn(
                              CHROME_BUTTON_CLASS,
                              "h-12 w-auto gap-1.5 px-3 disabled:pointer-events-none disabled:opacity-40",
                            )}
                            style={CHROME_BUTTON_STYLE}
                            title={
                              reorderingSections
                                ? "Finish reordering to expand or collapse"
                                : allCollapsed
                                  ? "Expand all sections"
                                  : "Collapse all sections"
                            }
                            aria-label={allCollapsed ? "Expand all sections" : "Collapse all sections"}
                          >
                            <ChevronDown
                              className="size-5 transition-transform"
                              strokeWidth={1.75}
                              style={{ transform: allCollapsed ? "rotate(-90deg)" : "rotate(0deg)" }}
                            />
                            <span className="inline-grid text-sm font-medium">
                              <span className="invisible col-start-1 row-start-1" aria-hidden>
                                Collapse
                              </span>
                              <span className="col-start-1 row-start-1 text-center">
                                {allCollapsed ? "Expand" : "Collapse"}
                              </span>
                            </span>
                          </button>
                          {canReorder && (
                            <>
                              <button
                                type="button"
                                data-tour="edit-reorder-btn"
                                data-tour-click={
                                  reorderingSections ? "edit-done-reordering" : "edit-reorder-btn"
                                }
                                onClick={() => setReorderingSections((on) => !on)}
                                className={cn(CHROME_BUTTON_CLASS, "h-12 w-auto gap-1.5 px-3")}
                                style={
                                  reorderingSections
                                    ? { background: "var(--primary-200)", color: "var(--primary-900)" }
                                    : CHROME_BUTTON_STYLE
                                }
                                title={reorderingSections ? "Save order" : "Reorder sections"}
                                aria-label={reorderingSections ? "Save order" : "Reorder sections"}
                                aria-pressed={reorderingSections}
                              >
                                {reorderingSections ? (
                                  <Check className="size-5" strokeWidth={2} />
                                ) : (
                                  <GripVertical className="size-5" strokeWidth={1.75} />
                                )}
                                <span className="inline-grid text-sm font-medium">
                                  <span className="invisible col-start-1 row-start-1" aria-hidden>
                                    Reorder
                                  </span>
                                  <span className="col-start-1 row-start-1 text-center">
                                    {reorderingSections ? "Save" : "Reorder"}
                                  </span>
                                </span>
                              </button>
                              {reorderingSections && (
                                <p
                                  className="inline-flex items-center gap-1 text-sm leading-relaxed text-muted-foreground"
                                  style={{ fontFamily: "var(--font-display)" }}
                                >
                                  Drag sections by the
                                  <GripVertical
                                    className="size-4 shrink-0 text-primary"
                                    strokeWidth={1.75}
                                    aria-hidden
                                  />
                                  handle to reorder.
                                </p>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}
            {filteredSections.map((section, idx) => (
              <SortableSection
                key={section.id}
                section={section}
                isAdmin={isSuperuser}
                isAdminOrAbove={isAdminOrAbove}
                staffReadOnly={staffReadOnly}
                noticeLocked={noticeLocked}
                reorderingMode={reorderingSections}
                tagFirstItem={idx === 0}
                collapsed={normalizedSearch ? false : collapsedSections.has(section.id)}
                features={{
                  attachments: true,
                  // Unconditional, and it must stay that way. This was briefly
                  // tied to `showMoveToReview` on the theory that per-item
                  // ready/draft means nothing without a REVIEW step. Wrong on
                  // both counts: the two are different things — one is a
                  // meeting-level transition, the other is a secretary's own
                  // "is this item finished" marker — and showMoveToReview is
                  // seeded false for every new district
                  // (NEW_DISTRICT_TOOLS_CONFIG), so the flags vanished for
                  // districts that had never turned the REVIEW step on.
                  itemStatus: true,
                  privateToggle: true,
                }}
                showMotion={isAdminOrAbove}
                onGenerateMotion={toolFlags.aiConsentActionEnabled && isProEnabled && isAdminOrAbove ? () => generateSectionMotion(section.id) : undefined}
                getItemEditHref={(item) => `${prefix}/meetings/${meeting.id}/items/${item.id}`}
                onWarmItemEdit={(item) => warmItemEdit(meeting.id, item.id)}
                onToggleCollapse={() => {
                  setCollapsedSections((prev) => {
                    const next = new Set(prev);
                    if (next.has(section.id)) next.delete(section.id);
                    else next.add(section.id);
                    return next;
                  });
                }}
                onTogglePrivate={() => toggleSectionPrivate(section.id)}
                onRemove={() => setDeletingSectionId(section.id)}
                onRename={(title) => renameSection(section.id, title)}
                onAddItem={() => setWizardSectionId(section.id)}
                onRemoveItem={(itemId) => setDeletingItem({ sectionId: section.id, itemId })}
                onToggleItemStatus={(itemId, status) => advanceItemStatus(section.id, itemId, status)}
                onToggleItemPrivate={(itemId) => toggleItemPrivate(section.id, itemId)}
                onReorderItems={(activeId, overId) => reorderItems(section.id, activeId, overId)}
                onUpdateDescription={(desc) => updateSectionDescription(section.id, desc)}
                onUpdateMotion={(motionText) => updateSectionMotion(section.id, motionText)}
                onUpdateMotionIsReady={(ready) => updateSectionMotionIsReady(section.id, ready)}
                onUpdateMotionSortOrder={(order) => updateSectionMotionSortOrder(section.id, order)}
                onUpdateDescriptionIsReady={(ready) => updateSectionDescriptionIsReady(section.id, ready)}
                onUpdateDescriptionIsPrivate={(isPrivate) => updateSectionDescriptionIsPrivate(section.id, isPrivate)}
                otherSectionsExist={visibleSections.length > 1}
                // Mirrors item-editor-client's `canMove`: admin-or-above can
                // move anything, everyone else only their own draft — so the
                // in-editor drag entry point and the item page's Move button
                // agree on who is allowed to move a given item. The meeting
                // being DRAFT/REVIEW isn't re-checked here because it's
                // already implied — a real item's drag handle only renders
                // (SortableItem's `canEdit`) once `!noticeLocked`.
                canRequestMoveItem={(item: AgendaEditorItem) =>
                  isAdminOrAbove || (item.createdBy === user?.id && item.status === "DRAFT")
                }
                onRequestMoveItem={(itemId) => {
                  const item = section.items.find((i) => i.id === itemId);
                  setMoveRequest({ sourceSectionId: section.id, itemId, itemTitle: item?.title ?? "" });
                  setMoveTargetSectionId(null);
                  setMoveError(null);
                }}
                canMarkReady={isAdminOrAbove}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {isSuperuser && !noticeLocked && (
        <div
          className="mt-3"
          data-tour="edit-add-section"
          aria-hidden={reorderingSections ? "true" : undefined}
          style={reorderingSections ? { opacity: 0.4, pointerEvents: "none", userSelect: "none" } : undefined}
        >
          <Button
            variant="outline"
            onClick={() => addSectionAt(meeting.sections.length)}
            disabled={reorderingSections}
            loading={creatingSection}
            className="h-auto min-h-[3.75rem] w-full py-3.5 rounded-lg border-dashed bg-card text-base text-text-light transition-transform active:scale-[0.98]"
          >
            {creatingSection ? "Creating section…" : "+ Create New Agenda Section"}
          </Button>
        </div>
      )}

      {packetMode && (
        <BoardPacketOptionsModal
          meetingId={meeting.id}
          prefix={prefix}
          mode={packetMode}
          onClose={() => setPacketMode(null)}
          onDownload={downloadPdf}
          prefetchedData={getPrefetchedPacketOptions(meeting.id)}
        />
      )}
      {showMinutesUpload && (
        <MinutesModal
          meetingId={meeting.id}
          meetingDate={meeting.date}
          meetingTitle={meeting.title}
          initialView="upload"
          onClose={() => setShowMinutesUpload(false)}
        />
      )}
      <ConfirmDialog
        open={showDeleteModal}
        onCancel={() => { setShowDeleteModal(false); setDeleteConfirmText(""); setDeleteError(null); }}
        tone="destructive"
        title="Delete Meeting"
        description="This action is permanent and cannot be undone. All sections, items, and attachments will be deleted."
        confirmTone="destructive"
        confirmLabel={deleting ? "Deleting..." : "Delete Meeting"}
        confirmDisabled={deleteConfirmText.toLowerCase() !== deleteConfirmPhrase.toLowerCase() || deleting}
        busyLabel="Deleting…"
        onConfirm={handleDeleteMeeting}
      >
        <p className="text-sm text-text-secondary">
          Type <strong className="text-destructive">{deleteConfirmPhrase}</strong> to confirm:
        </p>
        <Input
          value={deleteConfirmText}
          onChange={(e) => setDeleteConfirmText(e.target.value)}
          placeholder={deleteConfirmPhrase}
          autoFocus
        />
        <StatusErrorNote message={deleteError} />
      </ConfirmDialog>

      <ConfirmDialog
        open={showUnpublishModal}
        onCancel={() => { setShowUnpublishModal(false); setStatusError(null); }}
        title="Unpublish Meeting?"
        description="This will hide the agenda from the public. You can republish it at any time."
        confirmTone="warning"
        confirmLabel="Unpublish"
        onConfirm={() => {
          // Don't return the promise — ConfirmDialog's pending UI would cover
          // the success dialog that changeStatus opens for progress.
          void changeStatus("unpublish", "DRAFT", "unpublish", setShowUnpublishModal);
        }}
      >
        {statusError?.kind === "unpublish" && <StatusErrorNote message={statusError.message} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={showMoveToDraftModal}
        onCancel={() => { setShowMoveToDraftModal(false); setStatusError(null); }}
        title="Move Back to Draft?"
        description="This will return the agenda to draft. Board presidents will no longer see it in their dashboard."
        confirmTone="warning"
        confirmLabel="Move to Draft"
        onConfirm={() => {
          void changeStatus("move-to-draft", "DRAFT", "draft", setShowMoveToDraftModal);
        }}
      >
        {statusError?.kind === "draft" && <StatusErrorNote message={statusError.message} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={showMoveToReviewModal}
        onCancel={() => { setShowMoveToReviewModal(false); setStatusError(null); }}
        title="Move to Review?"
        description="Board presidents will be able to see this agenda in their dashboard. Only you and other admins can edit it."
        confirmLabel="Move to Review"
        confirmDisabled={!!releaseBlock}
        onConfirm={() => {
          void changeStatus("move-to-review", "REVIEW", "review", setShowMoveToReviewModal);
        }}
      >
        {releaseBlock ? (
          <StatusErrorNote
            message={releaseBlock.message}
            releasedMeeting={releaseBlock.released}
            upgradeUrl={`${prefix}/admin/settings/billing`}
          />
        ) : (
          statusError?.kind === "review" && (
            <StatusErrorNote
              message={statusError.message}
              releasedMeeting={statusError.releasedMeeting}
              upgradeUrl={statusError.upgradeUrl}
            />
          )
        )}
      </ConfirmDialog>

      {deletingItem && (() => {
        const section = meeting.sections.find((s) => s.id === deletingItem.sectionId);
        const item = section?.items.find((i) => i.id === deletingItem.itemId);
        return (
          <ConfirmDialog
            open
            onCancel={() => setDeletingItem(null)}
            title="Delete Item?"
            description={
              <><strong>{item?.title}</strong> and all its attachments will be permanently removed. This cannot be undone.</>
            }
            confirmTone="destructive"
            confirmLabel="Delete Item"
            onConfirm={() => { removeItem(deletingItem.sectionId, deletingItem.itemId); setDeletingItem(null); }}
          />
        );
      })()}

      {deletingSectionId && (() => {
        const section = meeting.sections.find((s) => s.id === deletingSectionId);
        return (
          <ConfirmDialog
            open
            onCancel={() => setDeletingSectionId(null)}
            title="Delete Section?"
            description={
              <><strong>{section?.title}</strong> and all its agenda items will be permanently removed. This cannot be undone.</>
            }
            confirmTone="destructive"
            confirmLabel="Delete Section"
            onConfirm={() => { removeSection(deletingSectionId); setDeletingSectionId(null); }}
          />
        );
      })()}

      {/* Drag-and-drop "move to another section" — dropped from a section's
          green move tile (SortableSection's onRequestMoveItem). This is the
          in-meeting-only counterpart to the item-editor page's full
          cross-meeting MoveModal: no meeting picker, since a drag can only
          ever originate inside this meeting's own editor. */}
      <Dialog
        open={!!moveRequest}
        onOpenChange={(open) => {
          if (open) return;
          setMoveRequest(null);
          setMoveTargetSectionId(null);
          setMoveError(null);
        }}
      >
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle className="text-primary" style={{ fontFamily: "var(--font-display)" }}>
              Move Item
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Move <strong className="text-foreground">{moveRequest?.itemTitle || "this item"}</strong> to:
          </p>
          <div className="flex flex-col gap-1.5 py-1 max-h-[50vh] overflow-y-auto">
            {moveRequest &&
              (() => {
                const destinations = visibleSections.filter((s) => s.id !== moveRequest.sourceSectionId);
                if (destinations.length === 0) {
                  return (
                    <p className="px-1 py-2 text-sm text-muted-foreground">
                      No other sections available.
                    </p>
                  );
                }
                return destinations.map((s) => {
                  const selected = moveTargetSectionId === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setMoveTargetSectionId(s.id)}
                      className="w-full rounded-lg border px-4 py-3 text-left text-sm font-medium transition-colors"
                      style={{
                        background: selected ? "var(--success-bg, #d1f5e4)" : "transparent",
                        borderColor: selected ? "var(--success, #0a6c44)" : "var(--border)",
                        color: selected ? "var(--success, #0a6c44)" : "var(--text)",
                      }}
                    >
                      {s.title}
                    </button>
                  );
                });
              })()}
          </div>
          {moveError && (
            <p className="text-sm" style={{ color: "var(--danger)" }}>
              {moveError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMoveRequest(null);
                setMoveTargetSectionId(null);
                setMoveError(null);
              }}
              disabled={movingItem}
            >
              Cancel
            </Button>
            <Button loading={movingItem} onClick={handleConfirmMoveItem} disabled={!moveTargetSectionId}>
              {movingItem ? "Moving…" : "Move item"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {showPublishModal && (
        <PublishChecklist
          meeting={meeting}
          aiItemSummaryEnabled={!!toolFlags.aiItemSummaryEnabled}
          aiPodcastEnabled={!!toolFlags.aiPodcastEnabled}
          aiPhoneBriefingEnabled={!!toolFlags.aiPhoneBriefingEnabled}
          error={statusError?.kind === "publish" ? statusError.message : null}
          errorReleasedMeeting={statusError?.kind === "publish" ? statusError.releasedMeeting : null}
          errorUpgradeUrl={statusError?.kind === "publish" ? statusError.upgradeUrl : null}
          onItemStatusChange={advanceItemStatus}
          onAttachmentPrivacyChange={(attachmentId, isPrivate) =>
            setMeeting((m) => ({
              ...m,
              sections: m.sections.map((s) => ({
                ...s,
                items: s.items.map((i) => ({
                  ...i,
                  attachments: i.attachments.map((a) => (a.id === attachmentId ? { ...a, isPrivate } : a)),
                })),
              })),
            }))
          }
          onPublish={async (share, acknowledgePrivacy) => {
            const meetingTitle = meeting.title;
            setStatusError(null);
            setShowPublishModal(false);
            setStatusNotice({ kind: "publish", meetingTitle, phase: "working" });
            const startedAt = Date.now();
            // A throw must take the busy dialog down too, not strand it.
            let res: Response | null = null;
            try {
              res = await fetch(`${prefix}/api/meetings/${meeting.id}/publish`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ share, acknowledgePrivacy }),
              });
            } catch (err) {
              console.error("[/api/meetings/publish] failed:", err);
            }
            if (res?.ok) {
              markTenantDataMutated();
              // Publishing may have claimed FREE's one release (see above).
              invalidatePublicConfig();
              await holdStatusBusy(startedAt);
              setMeeting({
                ...meeting,
                status: "PUBLISHED",
                ...(share.reviewCall !== undefined ? { phoneBriefingVisibleToBoard: share.reviewCall } : {}),
                ...(share.summary === false ? { aiSummaryVisibleToBoard: false } : {}),
                ...(share.podcast === false ? { podcastAudioVisibleToBoard: false } : {}),
              });
              setStatusNotice({ kind: "publish", meetingTitle, phase: "done" });
            } else {
              setStatusNotice(null);
              // The demo answers publishing with its "needs an account" notice.
              // Putting the checklist back would cover that notice and leave
              // the visitor on a modal that can only fail again.
              if (tenantSlug !== "demo") {
                setStatusError({
                  kind: "publish",
                  ...(res
                    ? await refusalDetails(res, "Couldn't publish this meeting. Try again.")
                    : { message: STATUS_NETWORK_ERROR }),
                });
                setShowPublishModal(true);
              }
            }
          }}
          onClose={() => { setShowPublishModal(false); setStatusError(null); }}
        />
      )}

      {statusCopy && statusNotice && (
        <SuccessDialog
          open
          busy={statusNotice.phase === "working"}
          onClose={() => setStatusNotice(null)}
          ariaId="status-change-confirm-edit"
          title={statusCopy.title}
          body={statusCopy.body}
        />
      )}

      <GuidedTour
        tourId="edit-meeting"
        steps={EDIT_TOUR_STEPS}
        eventName="start-tour"
        autoStart={!isDemoPath(pathname)}
      />

      {wizardSectionId !== null && (
        <AddItemWizardModal
          meetingId={meeting.id}
          sections={meeting.sections}
          tenantSlug={tenantSlug}
          canMarkReady={isAdminOrAbove}
          canMarkPrivate={isAdminOrAbove}
          canWritePrivateNote={isAdminOrAbove}
          defaultSectionId={wizardSectionId || undefined}
          onClose={() => setWizardSectionId(null)}
          onItemCreated={(item, sectionId) => {
            onWizardItemCreated(item, sectionId);
            clearItemEditCache();
          }}
        />
      )}

      {isSuperuser && (
        <Dialog
          open={editDetailsModalOpen}
          onOpenChange={(open) => {
            setEditDetailsModalOpen(open);
            // The reason was shown in here; a still-unsaved details error
            // stays and moves to the page banner.
            if (!open) setCommitteeError(null);
          }}
        >
          <DialogContent className="max-w-lg p-0 flex flex-col max-h-[90vh]">
            <DialogHeader className="px-5 py-4 border-b border-border bg-surface-warm text-left">
              <DialogTitle className="text-lg text-primary" style={{ fontFamily: "var(--font-display)" }}>
                Meeting Details
              </DialogTitle>
            </DialogHeader>
            <div className="p-5 overflow-y-auto">
              {/* Every field in here is notice — the whole form is read-only
                  once the agenda is posted. Saying so beats five disabled
                  inputs with no explanation. */}
              {noticeLocked && (
                <p className="mb-4 rounded-lg border border-warning/25 bg-warning-bg/60 px-3 py-2 text-sm text-warning">
                  These are the details the public was noticed about, so they are
                  locked while the meeting is {meeting.status === "ARCHIVED" ? "archived" : "published"}.
                  {meeting.status === "PUBLISHED" && isSuperuser
                    ? " Unpublish the meeting to change them."
                    : ""}
                </p>
              )}
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <Label htmlFor="md-title">Title</Label>
                  <Input
                    id="md-title"
                    value={meeting.title}
                    disabled={noticeLocked}
                    onChange={(e) => setMeeting({ ...meeting, title: e.target.value })}
                    onBlur={saveMeetingDetails}
                  />
                </div>
                <div>
                  <Label htmlFor="md-date">Date</Label>
                  <Input
                    id="md-date"
                    disabled={noticeLocked}
                    type="date"
                    value={meeting.date}
                    onChange={(e) => setMeeting({ ...meeting, date: e.target.value })}
                    onBlur={saveMeetingDetails}
                  />
                </div>
                <div>
                  <Label htmlFor="md-time">Time</Label>
                  <Input
                    id="md-time"
                    disabled={noticeLocked}
                    type="time"
                    value={timeTo24h(meeting.time)}
                    onChange={(e) => setMeeting({ ...meeting, time: timeTo12h(e.target.value) })}
                    onBlur={saveMeetingDetails}
                  />
                </div>
                <div>
                  <Label htmlFor="md-location">Location</Label>
                  <Textarea
                    id="md-location"
                    disabled={noticeLocked}
                    rows={2}
                    className="resize-none"
                    value={meeting.location}
                    onChange={(e) => setMeeting({ ...meeting, location: e.target.value })}
                    onBlur={saveMeetingDetails}
                  />
                </div>
              </div>
              {/* A committee votes with staff and community members, a different
                  set each time, so the board-roster vote grid and roll call would
                  record the wrong people. Not notice: editable once published. */}
              <label className="mt-5 flex items-start gap-3 border-t border-border pt-4 text-sm">
                <input
                  type="checkbox"
                  checked={meeting.motionsInNotes === true}
                  disabled={committeeSaving}
                  onChange={(e) => setMotionsInNotes(e.target.checked)}
                  className="mt-0.5 shrink-0"
                  style={{ width: 16, height: 16 }}
                />
                <span>
                  <span className="font-medium">Committee meeting</span>
                  <span className="block text-muted-foreground">
                    Voters aren&apos;t the board, so the minutes skip the board vote grid
                    and roll call. Record motions, votes and attendance in the notes.
                  </span>
                </span>
              </label>
            </div>
            <StatusErrorNote message={committeeError} className="mx-5 mb-3" />
            <StatusErrorNote message={detailsError} className="mx-5 mb-3" />
            <DialogFooter className="px-5 py-3 border-t border-border">
              <Button loading={finishDetails.pending} onClick={() => void finishDetails.run()}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </ContentReveal>
  );
}
