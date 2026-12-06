"use client";

import { saveFailureMessage } from "@/lib/save-failure";
import { useAsyncAction } from "@/lib/use-async-action";
import { useItemDestination } from "./use-item-destination";
import { useState, useEffect, useMemo, useRef, useTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Check, Lock, LockOpen, MoreHorizontal, ScanSearch, Search, Trash2 } from "lucide-react";
import EditorHeader, { StickyEdge, useStickyEdge } from "@/components/editor-header";
import MeetingDateTile from "@/components/meeting-date-tile";
import {
  CHROME_BUTTON_CLASS,
  CHROME_BUTTON_STYLE,
  CHROME_LABELED_CLASS,
  ICON_IN_LABELED_TILE,
} from "@/lib/editor-chrome";
import { CircleCheckIcon } from "@/components/ui/circle-check-icon";
import { CircleDashedIcon } from "@/components/ui/circle-dashed-icon";
import { ItemStatusToggle } from "@/components/agenda-editor/row-controls";
import { CopyIcon } from "@/components/ui/copy-icon";
import { ChromeLabel } from "@/components/chrome-label";
import { SaveIcon, type SaveIconHandle } from "@/components/ui/save-icon";
import { SquareArrowUpIcon } from "@/components/ui/square-arrow-up-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { nameInitials } from "@/lib/recent-activity";
import { cn } from "@/lib/utils";
import { createApi } from "@/lib/api-client";
import { splitTitle, badgeLabel } from "@/lib/agenda-titles";
import { editSize } from "@/components/agenda-editor/edit-type";
import { markTenantDataMutated } from "@/lib/tenant-data-freshness";
import { clearItemEditCache } from "@/lib/use-item-edit-prefetch";
import { AgendaItem, Attachment, ItemStatus, MeetingStatus, Role, RECOMMENDED_ACTION_TYPES, RecommendedActionType } from "@/lib/types";
import { PublishedFreezeBanner } from "@/components/published-freeze-banner";
import { usePublicEmbargo } from "@/components/public-embargo-bar";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import DescriptionEditor from "@/components/description-editor";
import {
  TOOLBAR_BTN_CLASS,
  TOOLBAR_BTN_DANGER_CLASS,
  TOOLBAR_PILL_CLASS,
  TOOLBAR_RADIUS_LG,
  TOOLBAR_TILE_BACKGROUND,
} from "@/components/tiptap-toolbar";
import { hasStoredBytes } from "@/lib/storage/file-ref";
import type { AttachmentEdit } from "@/components/edit-attachment-modal";
// Opens from the attachment list's Edit action, never on arrival. Its Radix
// Dialog renders nothing while closed, so gating the render at the call site
// below costs nothing and keeps this chunk unfetched until it is wanted.
const EditAttachmentModal = dynamic(
  () => import("@/components/edit-attachment-modal"),
  { ssr: false }
);
import type { QuickNavSection } from "../agenda-quick-nav";
import { useRegisterQuickNav } from "../quick-nav-context";
import { meetingBuilderChunk } from "../../edit/meeting-builder-chunk";
import { prefetchMeetingEditData } from "@/lib/use-meeting-edit-prefetch";
import { takeItemIsNew } from "@/lib/new-item-handoff";
import type { TourStep } from "@/components/guided-tour";
import { useRole } from "@/lib/role-context";
import { useFeature } from "@/lib/use-feature";
import { useAttachmentSummaryPoll } from "@/lib/use-attachment-summary-poll";
import { ResponsiveMenu } from "@/components/responsive-menu";
import { ContentReveal } from "@/components/content-reveal";
import {
  clearHighlight,
  highlightInEditor,
  selectInField,
  takePendingHighlight,
} from "@/lib/quality-review-highlight";
import FileUpload from "@/components/file-upload";
import DrivePickerUpload from "@/components/drive-picker-upload";
import HtmlPasteInput from "@/components/html-paste-input";
import LinkAttachmentInput from "@/components/link-attachment-input";

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

// Every modal below is rendered behind a `{someState && ...}` guard, so none of
// them is needed to paint the editor — yet as static imports they were part of
// the first chunk this page downloads. ReviewWritingModal is the expensive one:
// it pulls sanitize-html (~92 kB gzipped) that nothing else on the page needs.
//
// ssr: false is safe here (this is a Client Component, and none of these render
// on first paint). Consent/progress modals mount only while open.
const GenerateSummaryModal = dynamic(() => import("./modals/generate-summary-modal"), { ssr: false });
// Every AI entry point on the Private note opens this one modal. Dynamic for
// the same reason as the others, plus one of its own: it holds the Web Speech
// plumbing, which has no business in a chunk served to browsers that can't
// dictate at all.
const PrivateNoteAiModal = dynamic(() => import("@/components/private-note-ai-modal"), { ssr: false });
// Targeted AI reviews (Legal / Learning / Contract tabs) under the Private
// note. Its own fetch-driven state, so ssr:false for the same reason as the
// modals above.
const TargetedReviewTabs = dynamic(() => import("@/components/targeted-review-tabs"), { ssr: false });
const ReviewWritingModal = dynamic(() => import("./modals/review-writing-modal"), { ssr: false });
const AttachmentConfirmModal = dynamic(() => import("./modals/attachment-confirm-modal"), { ssr: false });
const MoveModal = dynamic(() => import("./modals/move-modal"), { ssr: false });
const MoveConfirmationModal = dynamic(() => import("./modals/move-confirmation-modal"), { ssr: false });
const CopyModal = dynamic(() => import("./modals/copy-modal"), { ssr: false });
const CopyConfirmationModal = dynamic(() => import("./modals/copy-confirmation-modal"), { ssr: false });
const AttachmentPreviewModal = dynamic(() => import("./modals/attachment-preview-modal"), { ssr: false });

/**
 * Quiet field labels — sentence case, normal weight — so they sit with the
 * sidebar / quick-view type rather than shouting in tracked uppercase.
 */
function FieldLabel({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "private" }) {
  return (
    <span
      className="block text-[1rem] font-normal"
      style={{ color: tone === "private" ? "var(--private)" : "var(--text-muted)" }}
    >
      {children}
    </span>
  );
}

function SectionHeading({
  children,
  tone = "muted",
}: {
  children: React.ReactNode;
  tone?: "muted" | "private";
}) {
  return (
    <span
      className="mb-3 flex items-center gap-1.5 text-xl font-medium"
      style={{ color: tone === "private" ? "var(--private)" : "var(--text-muted)" }}
    >
      {children}
    </span>
  );
}

/** Photo when we have one; otherwise first+last initials (same as the dashboard strip). */
function OwnerAvatar({
  name,
  image,
  sizeClass = "size-7",
  className,
}: {
  name: string;
  image?: string | null;
  sizeClass?: string;
  className?: string;
}) {
  return (
    <Avatar className={cn(sizeClass, className)}>
      <AvatarImage src={image ?? undefined} alt="" referrerPolicy="no-referrer" />
      <AvatarFallback
        className="text-[0.625rem] font-semibold tracking-tight"
        style={{ background: "var(--primary-100)", color: "var(--primary-700)" }}
      >
        {nameInitials(name || "?")}
      </AvatarFallback>
    </Avatar>
  );
}

type OwnerCandidate = {
  id: string;
  name: string;
  email: string;
  role: string;
  image: string | null;
};

const OWNER_ITEM_CLASS = "gap-2 cursor-pointer focus:bg-primary-100 focus:text-primary-900";

/**
 * Owner reassign menu: current owner pinned at top, then a type-to-filter
 * search, then the rest of the eligible roster. Shared by the header and
 * footer triggers so the two never drift.
 */
function OwnerPickerDropdown({
  align,
  ownerName,
  ownerImage,
  currentOwnerId,
  candidates,
  onAssign,
  chromeLabel = false,
}: {
  align: "start" | "end";
  ownerName: string;
  ownerImage: string | null;
  currentOwnerId: string | null | undefined;
  candidates: OwnerCandidate[];
  onAssign: (id: string) => void;
  /** Header control: the word "Owner" in the same label style as Save and Copy. */
  chromeLabel?: boolean;
}) {
  const [query, setQuery] = useState("");
  const current =
    candidates.find((u) => u.id === currentOwnerId) ??
    (currentOwnerId
      ? {
          id: currentOwnerId,
          name: ownerName || "Current owner",
          email: "",
          role: "",
          image: ownerImage,
        }
      : null);
  const others = candidates.filter((u) => u.id !== currentOwnerId);
  const q = query.trim().toLowerCase();
  const filtered = q
    ? others.filter(
        (u) =>
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.role.toLowerCase().includes(q)
      )
    : others;

  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Owner: ${ownerName || "unassigned"}`}
          title={ownerName ? `Owner: ${ownerName}` : "Change owner"}
          className="inline-flex h-12 shrink-0 items-center gap-1.5 rounded-lg px-2.5 transition-colors"
          style={{
            background: "rgba(0,0,0,0.06)",
            color: "var(--text)",
          }}
        >
          <OwnerAvatar name={ownerName || "?"} image={ownerImage} />
          {chromeLabel && <ChromeLabel>Owner</ChromeLabel>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="min-w-[16rem] border-border/50 p-0"
        // Keep focus in the search field — Radix otherwise moves it to the
        // first item and typeahead steals keystrokes from the input.
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <DropdownMenuLabel className="px-3 pt-2.5 pb-1.5 text-[0.6875rem] font-bold uppercase tracking-widest text-muted-foreground">
          Owner
        </DropdownMenuLabel>
        {current && (
          <DropdownMenuItem disabled className={cn(OWNER_ITEM_CLASS, "mx-1")}>
            <OwnerAvatar name={current.name} image={current.image} sizeClass="size-6" />
            <span className="min-w-0 flex-1 truncate text-sm">
              {current.name}
              {current.role ? <span className="ml-1 opacity-50">({current.role})</span> : null}
            </span>
            <Check className="size-3.5 shrink-0 opacity-60" strokeWidth={2.5} aria-hidden />
          </DropdownMenuItem>
        )}
        {others.length > 0 && (
          <div className="border-t border-border/50 px-2 py-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                strokeWidth={2}
                aria-hidden
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                placeholder="Search people…"
                aria-label="Search people"
                autoFocus
                className="h-8 w-full rounded-md border border-border/50 bg-transparent pl-8 pr-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-border focus:ring-1 focus:ring-ring"
              />
            </div>
          </div>
        )}
        <div className={cn("max-h-56 overflow-y-auto py-1", others.length > 0 && "border-t border-border/50")}>
          {filtered.map((u) => (
            <DropdownMenuItem
              key={u.id}
              onSelect={() => onAssign(u.id)}
              className={cn(OWNER_ITEM_CLASS, "mx-1")}
            >
              <OwnerAvatar name={u.name} image={u.image} sizeClass="size-6" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {u.name}
                <span className="ml-1 opacity-50">({u.role})</span>
              </span>
            </DropdownMenuItem>
          ))}
          {others.length > 0 && filtered.length === 0 && (
            <p className="px-3 py-2 text-sm text-muted-foreground">No matches</p>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Attachment list uses dnd-kit; keep it out of the first paint chunk. Upload
// sources are static (imported above) — they live in the Description/Private
// note toolbars, so four separate dynamic() loads made the icons trickle in.
const SortableAttachmentList = dynamic(() => import("./sortable-attachment-list"), {
  ssr: false,
});
// Type-only — erased at build, so this doesn't pull dnd-kit into this
// module's chunk the way a value import from the same file would.
import type { DragHandleProps } from "./sortable-attachment-list";

const ITEM_TOUR_STEPS: TourStep[] = [
  {
    target: "item-details-form",
    title: "Item Title",
    description:
      "The item's title, as it appears on the agenda. Once the agenda is published the title is locked, but the description, recommended action, Private Note and files below stay editable.",
    placement: "bottom",
  },
  {
    target: "item-status-toggle",
    title: "Item Status",
    description:
      "Click the DRAFT / READY pill to mark the item ready to publish, or send it back to draft. Only Admins and Superusers can mark an item Ready. It's a team signal and doesn't hide the item from the agenda.",
    placement: "bottom",
  },
  {
    target: "item-upload",
    title: "Upload Files",
    description:
      "Add a file with Upload (or drag one onto it), Drive if your district keeps files in Google Drive, Link, or HTML. These buttons add public files; the row under Private Note adds private ones. When AI file descriptions are on, uploads get a readable name and short description you can edit.",
    placement: "top",
  },
  {
    target: "item-attachments",
    title: "Attachments",
    description:
      "Files list under the field they were added to: public ones under Description, private ones under Private Note. Click a name to rename it or edit its description, drag to reorder, use the lock to make it public or private, or the bin to delete it.",
    placement: "top",
  },
  {
    target: "item-private-content",
    title: "Private content",
    description:
      "Everything in this tinted block is for the board only and never appears on the public agenda: the recommended action (Motion, Statement or Attendance), the Private Note, and the files added beneath it.",
    placement: "top",
  },
  {
    target: "item-review-writing",
    title: "Review Writing",
    description:
      "Ask AI to check the title, description and recommended action for spelling, grammar and clarity (paid plan, Admins and Superusers). Tick the suggestions you want, edit any of them, then Apply selected.",
    placement: "top",
  },
  {
    target: "item-save",
    title: "Save Changes",
    description:
      "Edits autosave as you type. The footer Save writes and returns to the meeting editor; the top Save writes and stays on this page. Move and Copy are in the top bar when those actions are available.",
    placement: "top",
  },
];

const statusConfig: Record<ItemStatus, { label: string; bg: string; color: string; dot: string }> = {
  DRAFT: { label: "Draft", bg: "var(--warning-bg)", color: "var(--warning)", dot: "#d97706" },
  READY_TO_PUBLISH: { label: "Ready", bg: "#ecfdf5", color: "#047857", dot: "#059669" },
};

const statusFlow: ItemStatus[] = ["DRAFT", "READY_TO_PUBLISH"];


/**
 * The five fields the autosave writes, as one comparable value.
 *
 * Both save paths below compare against the last one the server accepted, so
 * "has anything changed?" is asked in exactly one place and cannot drift from
 * the payload it guards.
 */
function editableFields(i: AgendaItem): string {
  return JSON.stringify([
    i.title,
    i.description,
    i.recommendedAction,
    i.recommendedActionType,
    i.aiSummary,
  ]);
}

/** The same five fields as a write body, so the two cannot drift apart. */
function editablePayload(i: AgendaItem) {
  return {
    title: i.title,
    description: i.description,
    recommendedAction: i.recommendedAction,
    recommendedActionType: i.recommendedActionType,
    aiSummary: i.aiSummary,
  };
}

export default function ItemEditorClient({
  meetingId,
  meetingTitle,
  meetingDate,
  meetingTime,
  meetingStatus,
  sectionId,
  sectionIsPrivate,
  sections,
  quickNavSections,
  qualityReviewAvailable,
  initialItem,
  createdByName,
  createdByImage,
  role,
  userId,
  aiItemSummaryEnabled,
  aiTargetedReviewEnabled,
  aiReviewWritingEnabled,
  googleDriveConfigured,
  drivePickerConfig,
  tenantId,
  fileWritesTo,
  hostedStorageConfigured,
  driveUploadsEnabled,
}: {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingTime: string;
  meetingStatus: MeetingStatus;
  sectionId: string;
  sectionIsPrivate: boolean;
  sections: { id: string; title: string }[];
  /** The quick-nav drawer's list — sections with just enough of each item to
   *  render a navigation row. Empty when the beta is off. */
  quickNavSections: QuickNavSection[];
  /** Server-resolved: a review exists for this meeting and this user may read it. */
  qualityReviewAvailable: boolean;
  initialItem: AgendaItem;
  createdByName: string;
  createdByImage?: string | null;
  role: Role;
  userId: string;
  /** This district may author private content at all. */
  aiItemSummaryEnabled: boolean;
  aiTargetedReviewEnabled: boolean;
  aiReviewWritingEnabled: boolean;
  googleDriveConfigured: boolean;
  drivePickerConfig: { pickerApiKey: string; appId: string } | null;
  /** Server-resolved — lets the upload buttons below skip their own client fetch. */
  tenantId: string | null;
  fileWritesTo: "hosted" | "drive";
  hostedStorageConfigured: boolean;
  driveUploadsEnabled: boolean;
}) {
  const { isProEnabled, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // Same role floor as the regenerate route itself (requireRole("SUPERUSER",
  // "ADMIN")) — showing the button to a role that would just get a 403 back
  // is worse than not showing it.
  const fileDescriptionFeature = useFeature(prefix, "aiFileDescriptionEnabled");
  const fileRenameFeature = useFeature(prefix, "aiFileRenameEnabled");
  const canGenerateAttachment =
    (role === "SUPERUSER" || role === "ADMIN") &&
    (fileDescriptionFeature.enabled || fileRenameFeature.enabled);
  const [generatingAttachment, setGeneratingAttachment] = useState(false);
  // deferRefresh: this page renders nothing on the server, so a router-cache
  // invalidation fired from here re-renders the chrome and nothing else. It
  // autosaves once per typing pause, so that was one wasted RSC render per
  // pause. The cache is still marked dirty; the refresh is paid on the way out.
  // createApi() returns a new object every render — memoized because the
  // effects below depend on it; an unmemoized api made that dependency change
  // every render, re-firing them (and their fetches) in an infinite loop.
  const api = useMemo(
    () => createApi(tenantSlug, { deferRefresh: true }),
    [tenantSlug]
  );
  const router = useRouter();
  // Which attachment row has its overflow drawer open below `md`. Keyed by id
  // rather than held per row, since the rows are rendered by a plain function.
  const [openAttachmentMenu, setOpenAttachmentMenu] = useState<string | null>(null);
  const [isSaveTransitioning, startSaveTransition] = useTransition();
  const [isMoveTransitioning, startMoveTransition] = useTransition();
  const [isCopyTransitioning, startCopyTransition] = useTransition();
  const [isReviewTransitioning, startReviewTransition] = useTransition();
  const isAdminOrAbove = role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN";
  const isSuperuser = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  const isOwner = initialItem.createdBy === userId;
  const canEdit =
    isAdminOrAbove ||
    (isOwner &&
      initialItem.status === "DRAFT" &&
      (meetingStatus === "DRAFT" || meetingStatus === "REVIEW"));
  // The item's title is public notice, so the API refuses it on a posted agenda
  // (`publish-freeze.ts`) while still accepting everything below it — the
  // recommended action included, since that is board-only and never reached the
  // public agenda. Disabling the one field here is what keeps that distinction
  // visible instead of arriving as a failed save.
  const noticeLocked = isNoticeFrozen(meetingStatus);
  const [item, setItem] = useState<AgendaItem>(
    { ...initialItem, attachments: initialItem.attachments.map((a) => ({ ...a })) }
  );
  /**
   * Seeded from /edit-data, which resolved this flag server-side moments ago
   * with the master AI switch already folded in.
   *
   * This used to re-ask /api/config/public on every mount, which cannot answer
   * anything the payload did not: both read the same settings through the same
   * 60s cache. What it did cost was a serverless invocation, an auth resolve
   * and a tenant-DB read on the mount of every single item you open. The only
   * case the refetch really covered is a district toggling AI in another tab,
   * so that is the only case still paying for it — see the visibility handler
   * below.
   */
  const [reviewWritingEnabled, setReviewWritingEnabled] = useState(aiReviewWritingEnabled);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      fetch(`${prefix}/api/config/public`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data) return;
          setReviewWritingEnabled(
            data.aiEnabled !== false && data.aiReviewWritingEnabled === true,
          );
        })
        .catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [prefix]);
  // Item content is locked private when either the item itself is private
  // or its parent section is — the section's privacy cascades visually even
  // when item.isPrivate is still false in the DB.
  const effectivePrivate = sectionIsPrivate || item.isPrivate;
  const privateTooltipText = sectionIsPrivate
    ? "Locked: this item's section is private. Nothing in this item will appear on the public agenda."
    : "Locked: this item is private. The item title still shows publicly, but description, recommended action, and attachments are hidden.";
  // Which section this item sits in — shown above the title field so the page
  // still names the section after the breadcrumb that used to carry it left.
  // Prefix is split out so "1." can share a column with the item's "A.".
  const sectionTitle = sections.find((s) => s.id === sectionId)?.title ?? "";
  const { prefix: sectionPrefix, name: sectionName } = splitTitle(sectionTitle);
  const [tenantMembers, setTenantMembers] = useState<OwnerCandidate[]>([]);
  const [ownerName, setOwnerName] = useState<string>(createdByName);
  const [ownerImage, setOwnerImage] = useState<string | null>(createdByImage ?? null);
  // The owner dropdown's options. Not on the critical path — the trigger
  // shows the current owner avatar (or initials) until the roster lands.
  useEffect(() => {
    if (!isAdminOrAbove) return;
    let cancelled = false;
    const load = () => {
      fetch(`${prefix}/api/tenant/members`)
        .then((r) => (r.ok ? r.json() : { data: [] }))
        .then((j) => { if (!cancelled) setTenantMembers(j.data ?? []); })
        .catch(() => { if (!cancelled) setTenantMembers([]); });
    };
    const idle = window.requestIdleCallback?.(load);
    const timer = idle === undefined ? window.setTimeout(load, 1000) : null;
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [isAdminOrAbove, prefix]);

  const ownerCandidates = useMemo(
    () => tenantMembers.filter((u) => ["SUPERUSER", "ADMIN", "STAFF"].includes(u.role)),
    [tenantMembers]
  );

  // Once the roster lands, refresh the current owner's photo/name from it.
  useEffect(() => {
    if (!item.createdBy) return;
    const match = tenantMembers.find((u) => u.id === item.createdBy);
    if (!match) return;
    setOwnerName(match.name);
    setOwnerImage(match.image);
  }, [tenantMembers, item.createdBy]);

  // Failed owner change / status toggle / attachment reorder. Each is shown next
  // to the control that failed (owner: under the header; status: under the
  // title; reorder: beside the attachment list) after the screen is put back.
  const [ownerError, setOwnerError] = useState<string | null>(null);
  const ownerInFlight = useRef(false);

  const assignOwner = async (next: string) => {
    if (!next || next === item.createdBy) return;
    // Two picks in a row would race their PUTs and their reverts.
    if (ownerInFlight.current) return;
    ownerInFlight.current = true;
    setOwnerError(null);
    const previous = item.createdBy;
    const previousOwnerName = ownerName;
    const previousOwnerImage = ownerImage;
    const selected = tenantMembers.find((u) => u.id === next);
    setItem((prev) => ({ ...prev, createdBy: next }));
    if (selected) {
      setOwnerName(selected.name);
      setOwnerImage(selected.image);
    }
    try {
      await api.items.update(meetingId, item.sectionId, item.id, { createdBy: next });
    } catch (err) {
      setItem((prev) => ({ ...prev, createdBy: previous }));
      setOwnerName(previousOwnerName);
      setOwnerImage(previousOwnerImage);
      setOwnerError(
        `The owner was not changed${previousOwnerName ? ` — it is still ${previousOwnerName}` : ""}. ${saveFailureMessage(err)}`,
      );
    } finally {
      ownerInFlight.current = false;
    }
  };

  const [reorderError, setReorderError] = useState<string | null>(null);

  const persistAttachmentOrder = (isPrivate: boolean, reordered: Attachment[]) => {
    const before = item.attachments.filter((a) => a.isPrivate === isPrivate);
    const others = item.attachments.filter((a) => a.isPrivate !== isPrivate);
    setReorderError(null);
    setItem({ ...item, attachments: [...others, ...reordered] });
    void Promise.allSettled(
      reordered.map((a) =>
        api.attachments.update(meetingId, sectionId, item.id, a.id, { sortOrder: a.sortOrder })
      )
    ).then((results) => {
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (!failed) return;
      // Put the list back the way it was so the screen matches what the server
      // may have kept, then try to restore the server's order for the writes
      // that did land (best effort: a failure here is already reported below).
      const originalOrder = new Map(before.map((a) => [a.id, a.sortOrder]));
      setItem((prev) => {
        const byId = new Map(prev.attachments.map((a) => [a.id, a]));
        const restored = before
          .map((a) => byId.get(a.id))
          .filter((a): a is Attachment => !!a)
          .map((a) => ({ ...a, sortOrder: originalOrder.get(a.id) ?? a.sortOrder }));
        const restoredIds = new Set(restored.map((a) => a.id));
        return { ...prev, attachments: [...prev.attachments.filter((a) => !restoredIds.has(a.id)), ...restored] };
      });
      void Promise.allSettled(
        before.map((a) =>
          api.attachments.update(meetingId, sectionId, item.id, a.id, { sortOrder: a.sortOrder })
        )
      );
      console.error("[/api/attachments] reorder failed:", failed.reason);
      setReorderError(
        `The new order of the ${isPrivate ? "private" : "public"} attachments was not saved, so they are back in their old order. ${saveFailureMessage(failed.reason)}`,
      );
    });
  };
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  // Remounts the check glyph on each save so the draw animation replays.
  const [saveFlashId, setSaveFlashId] = useState(0);
  // A failed save used to drop straight back to "idle", so the editor looked
  // like it had saved when the server had refused. Hold the server's reason.
  const [saveError, setSaveError] = useState<string | null>(null);
  // Regeneration re-asks the consent questions rather than reusing the answers
  // from upload — it is a fresh disclosure, and the file's context may have
  // changed since.
  const [generateSummaryModalOpen, setGenerateSummaryModalOpen] = useState(false);
  // Which field the run in flight writes into. Same prompt, same inputs, same
  // modal — the Description and Private note buttons differ only in this.
  const [summaryTarget, setSummaryTarget] = useState<"description" | "aiSummary">("aiSummary");
  // Ref as well as state: the checks effect is keyed on checksRunId and must
  // read the target chosen for *this* run without taking the setter's render
  // as a dependency and restarting the walk.
  const summaryTargetRef = useRef<"description" | "aiSummary">("aiSummary");
  // The Private note's write-with-AI modal (the robot). Its mic dictates in
  // place instead, with Condense offered afterwards; the Generate Summary flow
  // above is Description's alone.
  const [noteAiOpen, setNoteAiOpen] = useState(false);
  const [generatedSummaryPreview, setGeneratedSummaryPreview] = useState<string | null>(null);
  const [summaryGenerationError, setSummaryGenerationError] = useState<string | null>(null);
  // Live attachment-summary checklist state for the Generate Summary modal.
  // status flow: queued → checking → (done | missing | still-pending)
  type AttachmentCheckStatus = "queued" | "checking" | "done" | "missing" | "still-pending";
  const [attachmentChecks, setAttachmentChecks] = useState<{ id: string; fileName: string; status: AttachmentCheckStatus }[]>([]);
  const [checksPhase, setChecksPhase] = useState<"idle" | "checking" | "generating" | "preview" | "error">("idle");
  // Incremented each time the user opens the Generate Summary modal. The checks effect depends
  // only on this counter so internal setChecksPhase("generating") calls don't re-trigger the
  // cleanup and abort the in-flight POST.
  const [checksRunId, setChecksRunId] = useState(0);
  // Tripped by "Generate anyway" or by the natural completion of the cursor walk; the
  // running effect reads this via ref to short-circuit pending pauses.
  const skipChecksRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What the server is known to hold, so a save with nothing to say is skipped. */
  const savedRef = useRef(editableFields(initialItem));
  /**
   * The title the server holds, for the quick-nav drawer. The drawer's outline
   * arrives once in the /edit-data payload, so without this it showed the
   * pre-edit title until a reload. Updated when a save lands, not per
   * keystroke, so the drawer never shows a title the server does not have.
   */
  const [savedTitle, setSavedTitle] = useState(initialItem.title);
  const savedTitleRef = useRef(initialItem.title);
  const noteTitleSaved = (title: string) => {
    if (title === savedTitleRef.current) return;
    savedTitleRef.current = title;
    setSavedTitle(title);
    // Every prefetched sibling payload carries this item's old title in its
    // outline; hydrating from one would put the stale title back.
    clearItemEditCache();
  };
  const topSaveIconRef = useRef<SaveIconHandle>(null);

  /**
   * The title field's block. It is the last thing pinned to the top of this
   * page, so it — not the header above it — carries the hairline that
   * separates the chrome from the content scrolling under it, and
   * `useStickyEdge` fades that hairline in across the field's own travel.
   */
  const titleDockRef = useRef<HTMLDivElement | null>(null);
  useStickyEdge(titleDockRef);
  const bottomSaveIconRef = useRef<SaveIconHandle>(null);
  const recommendedActionRef = useRef<HTMLTextAreaElement>(null);
  const [reviewWritingModalOpen, setReviewWritingModalOpen] = useState(false);
  const [writingSuggestions, setWritingSuggestions] = useState<
    { field: "title" | "description" | "recommendedAction"; original: string; suggestion: string; reason: string }[] | null
  >(null);
  // Why the last Review Writing round failed. Held apart from the suggestions
  // so a failure is not shown as "no issues found".
  const [writingError, setWritingError] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<{
    id: string;
    fileName: string;
    description?: string;
    mimeType: string;
    fileSize: number;
    driveFileId: string | null;
    storageKey?: string | null;
    storageProvider?: string | null;
    url?: string;
    originalFileName: string;
    piiCounts?: Record<string, number>;
    isPrivate?: boolean;
    aiConsent?: boolean;
    /** The picked file, kept for the dialog's first-page preview. */
    file?: File;
  }[]>([]);
  // Files picked and still uploading / being described. The Review dialog
  // opens on the first of these, before the server is done, so the page
  // preview (drawn from the local file) and the progress show in one place.
  // Uploads run in pick order, so ready entries always precede these.
  const [processingFiles, setProcessingFiles] = useState<{ file: File; progress: number; aiDescribes: boolean }[]>([]);
  // Cancelled before the server finished: deleted the moment it reports in.
  const cancelledUploads = useRef(new Set<File>());
  const [pendingEdit, setPendingEdit] = useState({ fileName: "", description: "", isPrivate: true });
  const [showMoveModal, setShowMoveModal] = useState(false);
  // Shown inside the Move / Copy modals: the page-level saveError banner is
  // rendered behind their scrim, so a failure there looked like "nothing happened".
  const [moveError, setMoveError] = useState<string | null>(null);
  // Failed privacy / delete on an attachment. Shown beside the attachment list
  // itself: the page's saveError banner is at the very bottom of a long page.
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [moveConfirmation, setMoveConfirmation] = useState<
    { meetingId: string; meetingTitle: string; meetingDate: string } | null
  >(null);
  const [showCopyModal, setShowCopyModal] = useState(false);
  const [copyConfirmation, setCopyConfirmation] = useState<
    { meetingId: string; meetingTitle: string; meetingDate: string; newItemId: string; attachmentErrors: string[] } | null
  >(null);
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
  // Rename / re-describe / re-privatise an attached file. The row shows the
  // name as text and opens this, the way the composer does.
  const [editingAttachment, setEditingAttachment] = useState<AttachmentEdit | null>(null);
  const [attachmentEditError, setAttachmentEditError] = useState<string | null>(null);
  const [savingAttachmentEdit, setSavingAttachmentEdit] = useState(false);
  const [attachmentConfirmError, setAttachmentConfirmError] = useState<string | null>(null);
  const [confirmingAttachment, setConfirmingAttachment] = useState(false);
  // True while the background summary workflow is still writing. The save below
  // leaves aiSummary out of its payload for as long as it is set: regenerate
  // nulls the column before returning, so sending that null would clobber the
  // summary if the workflow landed between the last poll and the click.
  const [summaryPending, setSummaryPending] = useState(false);
  const [summaryTimedOut, setSummaryTimedOut] = useState(false);
  // Which attachment a summary is actually outstanding for — tracked
  // independently of the dialog being open, since closing the dialog before
  // the background workflow lands stops the poll (attachmentId goes null)
  // without resolving it. Reopening the SAME attachment needs to resume
  // watching it rather than treat it as fresh; reopening a DIFFERENT one
  // must not inherit the leftover pending state. Without this, reopening
  // unconditionally cleared summaryPending, which also defeated saveAttachmentEdit's
  // clobber guard below and let an unrelated Save overwrite the
  // still-generating (or just-landed) summary with null.
  const pendingSummaryAttachmentIdRef = useRef<string | null>(null);

  useAttachmentSummaryPoll({
    attachmentId: editingAttachment?.id ?? null,
    active: summaryPending,
    prefix,
    onResolved: (summary) => {
      setSummaryPending(false);
      pendingSummaryAttachmentIdRef.current = null;
      const id = editingAttachment?.id;
      setEditingAttachment((prev) => (prev ? { ...prev, aiSummary: summary } : prev));
      if (id) {
        setItem((prev) => ({
          ...prev,
          attachments: prev.attachments.map((a) =>
            a.id === id ? { ...a, aiSummary: summary } : a
          ),
        }));
      }
    },
    onGaveUp: () => {
      setSummaryPending(false);
      pendingSummaryAttachmentIdRef.current = null;
      setSummaryTimedOut(true);
    },
  });

  // Prefetch move-target meetings so the Move button knows whether any other
  // editable meeting exists (controls button visibility) and the dropdown is
  // populated by the time the user opens the modal. Only runs for editors on
  // an editable source meeting.
  // The public-release countdown, for the head of the published notice.
  const embargoFor = usePublicEmbargo();
  const canMove = canEdit && (meetingStatus === "DRAFT" || meetingStatus === "REVIEW");
  const homeDestination = useMemo(() => ({ meetingId, sections }), [meetingId, sections]);
  const move = useItemDestination({ api, enabled: canMove, home: homeDestination });

  // Copy is the mirror of Move: available once the meeting is published
  // (frozen), rather than while it's still DRAFT/REVIEW. It always lands in a
  // different meeting — a published agenda can't grow a new item on itself —
  // so the same DRAFT/REVIEW meeting list Move uses for its dropdown works
  // here as the set of valid destinations.
  const canCopy = isAdminOrAbove && (meetingStatus === "PUBLISHED" || meetingStatus === "ARCHIVED");

  const copy = useItemDestination({ api, enabled: canCopy, selectFirst: true });

  const copyItem = () => {
    if (!copy.sectionId) return;
    setCopyError(null);
    startCopyTransition(async () => {
      try {
        const copied = await api.items.copy(meetingId, sectionId, item.id, {
          targetSectionId: copy.sectionId,
        });
        setShowCopyModal(false);
        setCopyConfirmation({
          meetingId: copied.meetingId,
          meetingTitle: copied.meetingTitle,
          meetingDate: copied.meetingDate,
          newItemId: copied.item.id,
          attachmentErrors: copied.attachmentErrors,
        });
      } catch (err) {
        setCopyError(saveFailureMessage(err));
      }
    });
  };

  /**
   * Every write of the item's fields, in the order they were asked for.
   *
   * The autosave and the flush could previously be in flight at once. Flushing
   * clears a PENDING autosave timer, but once that timer has fired the request
   * is already on its way and there is no timer left to clear — so leaving the
   * page a moment after typing sent a second PUT carrying newer text while the
   * first was still travelling. Two writes of the same row, no ordering
   * guarantee between them, and no version column on the server to reject the
   * stale one: if the older arrived last it overwrote the newer, and the last
   * second of typing was lost with the editor showing "Saved".
   *
   * Chaining each write onto the previous one makes that impossible without a
   * server change — the second request is not sent until the first has
   * answered, so the newest content is always written last. The chain swallows
   * failures so one rejected save does not strand every save after it; each
   * caller still sees its own error and shows it.
   */
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const saveItemFields = (snapshot: string, fields: ReturnType<typeof editablePayload>) => {
    const run = saveChainRef.current.then(async () => {
      await api.items.update(meetingId, sectionId, item.id, fields);
      savedRef.current = snapshot;
      noteTitleSaved(fields.title);
    });
    saveChainRef.current = run.catch(() => {});
    return run;
  };

  // Autosave. Skip when nothing changed vs the last accepted write — same
  // gate flushSave uses. That also covers mount (and React Strict Mode's
  // double effect invoke): the first-render ref used to get consumed on the
  // first invoke, so the second thought the pristine load was an edit and
  // flashed Saving on every open.
  useEffect(() => {
    if (!canEdit) return;
    const snapshot = editableFields(item);
    if (snapshot === savedRef.current) return;
    setSaveState("saving");
    const timer = setTimeout(async () => {
      saveTimerRef.current = null;
      try {
        await saveItemFields(snapshot, editablePayload(item));
        setSaveError(null);
        setSaveState("saved");
        setTimeout(() => setSaveState("idle"), 2000);
      } catch (err) {
        setSaveError(saveFailureMessage(err));
        setSaveState("idle");
      }
    }, 1000);
    saveTimerRef.current = timer;
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.title, item.description, item.recommendedAction, item.recommendedActionType, item.aiSummary]);

  // Writes whatever is unsaved and throws if the server refuses it.
  const saveUnsaved = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!canEdit) return;
    const snapshot = editableFields(item);
    // Nothing has been typed since the last successful save. Every exit from
    // this page calls this — Back, the quick-nav drawer, the unmount below —
    // so without the check, opening an item and leaving it alone still spent a
    // write, on the click the user is waiting out.
    if (snapshot === savedRef.current) return;
    await saveItemFields(snapshot, editablePayload(item));
    setSaveError(null);
  };

  const flushSave = async () => {
    try {
      await saveUnsaved();
    } catch (err) {
      setSaveError(saveFailureMessage(err));
    }
  };

  /**
   * Save whatever is unsaved when this editor goes away.
   *
   * The autosave above waits a second after your last keystroke, and its
   * cleanup clears that timer — so an edit made in the last second was dropped
   * by any exit that did not flush first. Back and the quick-nav drawer did;
   * prev/next, the sidebar and every other link out did not, and prev/next is
   * exactly how you move through an agenda. Firing from the unmount covers all
   * of them at once. `fetch` is not cancelled by unmounting, so the request
   * outlives the component and completes.
   *
   * Safe to run unconditionally because flushSave is a no-op when nothing
   * changed — including for React StrictMode's mount/unmount/mount in
   * development, which would otherwise write on every open.
   */
  /**
   * Leaving the item, for both the header's back arrow and its close button.
   * The pending autosave is flushed first — a click straight out of a focused
   * field would otherwise drop what was typed into it.
   */
  const [navigating, setNavigating] = useState(false);
  // Set once a save has been refused. The first Back stays put so the edit is
  // not dropped without a word; the next one leaves anyway, because a save that
  // can never succeed must not trap the person on this page. Any further edit
  // clears it (below), so Back tries the save again.
  const leaveAnyway = useRef(false);
  useEffect(() => {
    leaveAnyway.current = false;
  }, [item]);
  const leave = useAsyncAction(async () => {
    if (!leaveAnyway.current) {
      try {
        await saveUnsaved();
      } catch (err) {
        const message = saveFailureMessage(err);
        setSaveError(message);
        leaveAnyway.current = true;
        throw new Error(
          `Your changes were not saved, so you are still on this item. ${message} Click Back again to leave without saving.`,
        );
      }
    }
    // Ask for the agenda now, so it loads while the route changes instead of
    // after the editor has mounted and noticed it has nothing. After the save
    // above on purpose: a request sent before it would describe the agenda
    // without this item's changes, and the cache refuses those.
    prefetchMeetingEditData(prefix, meetingId);
    void meetingBuilderChunk.load().catch(() => {});
    // Stay busy until this page is gone: the push resolves after `run` does.
    setNavigating(true);
    router.push(`${prefix}/meetings/${meetingId}/edit`);
  });
  const leaveToMeeting = () => void leave.run();
  // Next keeps this page alive, hidden, after Back navigates away (React
  // Activity under cacheComponents), and shows it again as it was when you
  // come back to this item. Without this the Back arrow would still read
  // "leaving" and spin forever. The cleanup runs when the page is hidden.
  useEffect(() => () => setNavigating(false), []);

  const flushSaveRef = useRef(flushSave);
  useEffect(() => {
    flushSaveRef.current = flushSave;
  });
  useEffect(() => () => void flushSaveRef.current(), []);

  // Publish what the quick-nav drawer needs. It renders in
  // meetings/[id]/layout.tsx, above this route, so it survives a jump to
  // another item or back to the agenda — which means it cannot read any of
  // this from props and has to be handed it.
  const liveQuickNavSections = useMemo(
    () =>
      quickNavSections.map((s) => ({
        ...s,
        items: s.items.map((i) => (i.id === item.id ? { ...i, title: savedTitle } : i)),
      })),
    [quickNavSections, item.id, savedTitle],
  );
  const quickNavState = useMemo(
    () => ({
      meetingId,
      meetingDate,
      prefix,
      sections: liveQuickNavSections,
      currentItemId: item.id,
      qualityReviewAvailable,
    }),
    [
      liveQuickNavSections,
      meetingId,
      meetingDate,
      prefix,
      item.id,
      qualityReviewAvailable,
    ],
  );
  useRegisterQuickNav(quickNavState, flushSave);

  // This page used to load the whole meeting (GET /api/meetings/[id], the
  // heaviest read in the app), /api/config/public and /minutes-file on every
  // item open, to publish Details / Print / Tools actions for the quick-view
  // drawer's header. Nothing reads those actions any more — the drawer has no
  // such header — so three function invocations per item open bought nothing.
  // If the header returns, load its data when the drawer opens, and take the
  // meeting and tool flags from the agenda editor's /edit-data payload.

  // An item created by the quick view's + arrives called "Untitled item".
  // Select it so typing replaces it — the same thing a rename does everywhere
  // else, and the reason the + is one click rather than two. Runs at most once
  // per created item: takeItemIsNew erases the note as it reads it, so a
  // reload, a return visit, or any item reached another way is untouched.
  const titleRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!takeItemIsNew(item.id)) return;
    const el = titleRef.current;
    if (!el || el.disabled) return;
    el.focus();
    el.select();
  }, [item.id]);

  // Arriving from a Quality Review spelling finding: show the words it quoted.
  // Retries because the rich-text editors render a beat after this mounts, and
  // a collapsed editor only shows its full text once focused.
  useEffect(() => {
    const note = takePendingHighlight(item.id);
    if (!note) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const attempt = () => {
      if (note.field === "title") return selectInField(titleRef.current, note.finds);
      if (note.field === "recommendedAction") {
        return selectInField(recommendedActionRef.current, note.finds);
      }
      const root = document.querySelector<HTMLElement>(`[data-qr-field="${note.field}"] .ProseMirror`);
      root?.focus({ preventScroll: true });
      return highlightInEditor(root, note.finds);
    };
    [0, 200, 600, 1500].forEach((delay) => timers.push(setTimeout(attempt, delay)));
    const clear = () => clearHighlight();
    // Any click or key means the person has taken over; drop the paint.
    document.addEventListener("pointerdown", clear, { once: true });
    document.addEventListener("keydown", clear, { once: true });
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("pointerdown", clear);
      document.removeEventListener("keydown", clear);
      clearHighlight();
    };
    // Once per arrival at an item.
  }, [item.id]);

  useEffect(() => {
    const el = recommendedActionRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [item.recommendedAction]);

  // Drives the live attachment-summary checklist for the Generate Summary modal.
  // Walks each attachment with a cursor (1s pause for done, 2.5s for still-pending),
  // refetches state from the server after the walk, and loops until everything settles.
  // Then transitions to "generating" and calls /generate-summary. "Generate anyway"
  // (skipChecksRef) and modal close (checksPhase change) both abort cleanly.
  useEffect(() => {
    if (checksRunId === 0) return;

    let cancelled = false;
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      // Allow skipChecksRef to short-circuit long pending waits without waiting the full duration.
      const poll = setInterval(() => {
        if (cancelled || skipChecksRef.current) {
          clearTimeout(t);
          clearInterval(poll);
          resolve();
        }
      }, 100);
    });

    const fetchStatus = async () => {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/sections/${sectionId}/items/${item.id}/attachment-summary-status`);
      if (!res.ok) return null;
      const json = await res.json();
      return json.attachments as { id: string; fileName: string; hasSummary: boolean; isPending: boolean }[];
    };

    const startGenerate = async () => {
      if (cancelled) return;
      const target = summaryTargetRef.current;
      setChecksPhase("generating");
      try {
        // The route builds its prompt from the DB row and, in "append" mode,
        // adds to the stored value — so anything typed since the last save has
        // to land first, or the generated text would be appended to a stale
        // field and applying it would discard the unsaved edits.
        await api.items.update(meetingId, sectionId, item.id, {
          title: item.title,
          description: item.description,
          recommendedAction: item.recommendedAction,
          recommendedActionType: item.recommendedActionType,
          aiSummary: item.aiSummary,
        }).then(() => noteTitleSaved(item.title), () => {});
        if (cancelled) return;
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/sections/${sectionId}/items/${item.id}/generate-summary`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Append rather than overwrite: a user who has already written
          // something there wants the AI after it, not instead of it.
          body: JSON.stringify({ target, mode: "append" }),
        });
        if (cancelled) return;
        if (res.ok) {
          // The route persists the target field, which this page server-renders.
          markTenantDataMutated();
          const json = await res.json();
          setGeneratedSummaryPreview(
            (target === "description" ? json.data.description : json.data.aiSummary) ?? null
          );
          setChecksPhase("preview");
        } else {
          const err = await res.json().catch(() => ({}));
          setSummaryGenerationError(err.error ?? "Could not generate a summary.");
          setChecksPhase("error");
        }
      } catch {
        if (cancelled) return;
        setSummaryGenerationError("Could not generate a summary.");
        setChecksPhase("error");
      }
    };

    const run = async () => {
      const initial = await fetchStatus();
      if (cancelled) return;
      if (!initial) {
        // Status fetch failed — fall through to generation anyway, server will use whatever it has.
        await startGenerate();
        return;
      }

      // If everything is already settled (done or won't-finish), still play a brief animation
      // so the user sees the work happening — but cap the total to ~5s.
      const allSettled = initial.every((a) => a.hasSummary || !a.isPending);
      const fastPath = allSettled;

      let current = initial;
      // Up to ~3 cycles; refetch between cycles. After that, force generate even if some are stuck.
      for (let cycle = 0; cycle < 3; cycle++) {
        if (cancelled) return;

        for (let i = 0; i < current.length; i++) {
          if (cancelled || skipChecksRef.current) break;

          // Mark this attachment as "checking"
          setAttachmentChecks((prev) => {
            const next = [...prev];
            const idx = next.findIndex((p) => p.id === current[i].id);
            if (idx >= 0 && next[idx].status !== "done" && next[idx].status !== "missing") {
              next[idx] = { ...next[idx], status: "checking" };
            }
            return next;
          });

          const a = current[i];
          let pause: number;
          if (fastPath) {
            pause = Math.max(300, Math.min(1200, Math.floor(5000 / current.length)));
          } else if (a.hasSummary) {
            pause = 1000;
          } else if (a.isPending) {
            pause = 2500;
          } else {
            pause = 800;
          }
          await sleep(pause);
          if (cancelled) return;

          setAttachmentChecks((prev) => {
            const next = [...prev];
            const idx = next.findIndex((p) => p.id === a.id);
            if (idx >= 0) {
              const status: AttachmentCheckStatus = a.hasSummary
                ? "done"
                : a.isPending
                  ? "still-pending"
                  : "missing";
              next[idx] = { ...next[idx], status };
            }
            return next;
          });
        }

        if (cancelled || skipChecksRef.current) break;

        // Done walking — if anything is still pending, refetch and walk again.
        const stillPending = current.some((a) => !a.hasSummary && a.isPending);
        if (!stillPending) break;

        const refreshed = await fetchStatus();
        if (cancelled) return;
        if (!refreshed) break;
        current = refreshed;
      }

      if (cancelled) return;
      await startGenerate();
    };

    run();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checksRunId]);

  const [justMovedId, setJustMovedId] = useState<string | null>(null);

  // Attachments whose privacy write has not answered yet. A second flip before
  // then would send two PUTs that can land in either order, leaving the server
  // opposite to the screen — and this is the flag that decides who can read the
  // file. The ref refuses the second click in the same tick; the state disables
  // the padlock so it also looks unavailable.
  const privacyInFlight = useRef(new Set<string>());
  const [privacyBusy, setPrivacyBusy] = useState<ReadonlySet<string>>(new Set());

  const toggleAttachmentPrivate = async (attachmentId: string) => {
    if (privacyInFlight.current.has(attachmentId)) return;
    setAttachmentError(null);
    const attachment = item.attachments.find((a) => a.id === attachmentId);
    if (!attachment) return;
    const previous = attachment.isPrivate;
    const next = !previous;
    const setPrivate = (value: boolean) =>
      setItem((prev) => ({
        ...prev,
        attachments: prev.attachments.map((a) => (a.id === attachmentId ? { ...a, isPrivate: value } : a)),
      }));

    privacyInFlight.current.add(attachmentId);
    setPrivacyBusy(new Set(privacyInFlight.current));
    setPrivate(next);
    setJustMovedId(attachmentId);
    setTimeout(() => setJustMovedId(null), 3000);
    try {
      await api.attachments.update(meetingId, sectionId, item.id, attachmentId, { isPrivate: next });
    } catch (err) {
      // The screen moved first; put it back so it never claims a privacy the
      // server did not record.
      setPrivate(previous);
      setJustMovedId(null);
      setAttachmentError(
        `That attachment was not changed — it is still ${previous ? "private" : "public"}. ${saveFailureMessage(err)}`,
      );
    } finally {
      privacyInFlight.current.delete(attachmentId);
      setPrivacyBusy(new Set(privacyInFlight.current));
    }
  };

  const saveAttachmentEdit = async () => {
    if (!editingAttachment || savingAttachmentEdit) return;
    const { id, fileName, description, isPrivate, aiSummary } = editingAttachment;
    const trimmed = fileName.trim();
    if (!trimmed) return;
    // A link attachment keeps name and description in step — the row shows
    // the name and the viewer shows the description, and one of the two
    // silently drifting is what the inline inputs used to cause.
    const isLink = item.attachments.find((a) => a.id === id)?.mimeType === "text/html";
    setSavingAttachmentEdit(true);
    setAttachmentEditError(null);
    try {
      await api.attachments.update(meetingId, sectionId, item.id, id, {
        fileName: trimmed,
        description: (isLink ? trimmed : description) || undefined,
        ...(effectivePrivate ? {} : { isPrivate }),
        ...(summaryPending ? {} : { aiSummary: aiSummary?.trim() || null }),
      });
      setItem({
        ...item,
        attachments: item.attachments.map((a) =>
          a.id === id
            ? {
                ...a,
                fileName: trimmed,
                description: isLink ? trimmed : description,
                isPrivate,
                ...(summaryPending ? {} : { aiSummary: aiSummary?.trim() || null }),
              }
            : a
        ),
      });
      setEditingAttachment(null);
    } catch (err) {
      // Left open on failure — the typed values are still in the fields, so
      // Save is its own retry. Closing here would have looked like it worked.
      setAttachmentEditError(
        err instanceof Error ? err.message : "Couldn't save changes. Please try again."
      );
    } finally {
      setSavingAttachmentEdit(false);
    }
  };

  const generateAttachmentEdit = async () => {
    if (!editingAttachment || generatingAttachment) return;
    const { id, isPrivate } = editingAttachment;
    setGeneratingAttachment(true);
    setAttachmentEditError(null);
    try {
      const result = await api.attachments.regenerate(meetingId, sectionId, item.id, id, {
        aiConsent: true,
        isPrivate,
      });
      // aiSummary cleared to match what the route just wrote: it nulls the
      // column and hands the rewrite to a background workflow. Leaving the old
      // text on screen would show a summary of the previous run as though it
      // described the new one. The dialog polls for the replacement.
      setEditingAttachment((prev) =>
        prev && prev.id === id
          ? { ...prev, fileName: result.fileName, description: result.description ?? "", aiSummary: null }
          : prev
      );
      setItem((prevItem) => ({
        ...prevItem,
        attachments: prevItem.attachments.map((a) =>
          a.id === id
            ? { ...a, fileName: result.fileName, description: result.description ?? "", aiSummary: null }
            : a
        ),
      }));
      setSummaryTimedOut(false);
      setSummaryPending(true);
      pendingSummaryAttachmentIdRef.current = id;
    } catch (err) {
      console.error("[item-editor] Failed to regenerate attachment:", err);
      setAttachmentEditError(
        err instanceof Error ? err.message : "Couldn't generate a description. Please try again."
      );
    } finally {
      setGeneratingAttachment(false);
    }
  };

  const pendingAttachment = pendingAttachments.length > 0 ? pendingAttachments[0] : null;
  const processingHead = pendingAttachment ? null : processingFiles[0] ?? null;
  const pendingTotal = pendingAttachments.length + processingFiles.length;
  const hasMorePending = pendingTotal > 1;

  const uploadReview = {
    onQueued: (files: File[], aiDescribes: boolean) =>
      setProcessingFiles((prev) => [...prev, ...files.map((file) => ({ file, progress: 0, aiDescribes }))]),
    onProgress: (file: File, progress: number) =>
      setProcessingFiles((prev) =>
        prev.some((p) => p.file === file && p.progress !== progress)
          ? prev.map((p) => (p.file === file ? { ...p, progress } : p))
          : prev
      ),
    // The error itself is shown under the upload button by FileUpload.
    onFailed: (file: File) => setProcessingFiles((prev) => prev.filter((p) => p.file !== file)),
  };

  const showAttachmentConfirmation = (
    attachment: { id: string; fileName: string; description?: string; mimeType: string; fileSize: number; driveFileId: string | null; storageKey?: string | null; storageProvider?: string | null; url?: string; piiCounts?: Record<string, number>; isPrivate?: boolean; aiConsent?: boolean },
    originalFileName: string,
    file?: File
  ) => {
    if (file) {
      setProcessingFiles((prev) => prev.filter((p) => p.file !== file));
      if (cancelledUploads.current.delete(file)) {
        api.attachments.delete(meetingId, sectionId, item.id, attachment.id).catch((err) => {
          console.error("[item-editor] Failed to delete a cancelled upload:", err);
        });
        return;
      }
    }
    setPendingAttachments((prev) => {
      const next = [...prev, { ...attachment, originalFileName, file }];
      // If this is the first one, populate the edit form
      if (prev.length === 0) {
        setPendingEdit({ fileName: attachment.fileName, description: attachment.description || "", isPrivate: attachment.isPrivate ?? true });
      }
      return next;
    });
  };

  const confirmAttachment = async (overrides?: { isPrivate?: boolean }) => {
    // "Add as private" saves in the same click that chose it, before state updates.
    const edit = { ...pendingEdit, ...overrides };
    if (!pendingAttachment || confirmingAttachment) return;
    setConfirmingAttachment(true);
    setAttachmentConfirmError(null);
    try {
      await api.attachments.update(meetingId, sectionId, item.id, pendingAttachment.id, {
        fileName: edit.fileName,
        description: edit.description || undefined,
        isPrivate: edit.isPrivate,
      });
    } catch (err) {
      // Left open on failure — the typed values are still in pendingEdit, so
      // Add Attachment is its own retry rather than silently moving on with
      // whatever the server inserted by default.
      setConfirmingAttachment(false);
      setAttachmentConfirmError(
        err instanceof Error ? err.message : "Couldn't save this attachment. Please try again."
      );
      return;
    }
    setConfirmingAttachment(false);
    setItem((prev) => ({
      ...prev,
      attachments: [
        ...prev.attachments,
        {
          id: pendingAttachment.id,
          agendaItemId: prev.id,
          fileName: edit.fileName,
          description: edit.description || undefined,
          mimeType: pendingAttachment.mimeType,
          fileSize: pendingAttachment.fileSize,
          driveFileId: pendingAttachment.driveFileId,
          storageKey: pendingAttachment.storageKey ?? null,
          storageProvider: pendingAttachment.storageProvider ?? null,
          url: pendingAttachment.url,
          sortOrder: prev.attachments.length,
          isPrivate: edit.isPrivate,
        },
      ],
    }));
    // Advance to next pending attachment
    setPendingAttachments((prev) => {
      const next = prev.slice(1);
      if (next.length > 0) {
        setPendingEdit({ fileName: next[0].fileName, description: next[0].description || "", isPrivate: next[0].isPrivate ?? true });
      }
      return next;
    });
  };

  // A second click on Cancel while the DELETE is on its way would advance the
  // queue twice and skip a file the user never saw.
  const cancelInFlight = useRef(false);
  const [cancellingAttachment, setCancellingAttachment] = useState(false);

  const cancelAttachment = async () => {
    // Still uploading: drop it from the queue now and delete the attachment
    // when the server reports it (showAttachmentConfirmation).
    if (!pendingAttachment && processingHead) {
      cancelledUploads.current.add(processingHead.file);
      setProcessingFiles((prev) => prev.filter((p) => p.file !== processingHead.file));
      return;
    }
    if (!pendingAttachment || cancelInFlight.current) return;
    cancelInFlight.current = true;
    setCancellingAttachment(true);
    try {
      await api.attachments.delete(meetingId, sectionId, item.id, pendingAttachment.id);
    } catch (err) {
      // Non-fatal: worst case an orphaned row/blob remains, not lost user
      // input — the user is walking away from this file, not retrying it.
      console.error("[item-editor] Failed to delete a cancelled pending attachment:", err);
    } finally {
      cancelInFlight.current = false;
      setCancellingAttachment(false);
    }
    setAttachmentConfirmError(null);
    // Advance to next pending attachment
    setPendingAttachments((prev) => {
      const next = prev.slice(1);
      if (next.length > 0) {
        setPendingEdit({ fileName: next[0].fileName, description: next[0].description || "", isPrivate: next[0].isPrivate ?? true });
      }
      return next;
    });
  };

  const addLinkAttachment = (attachment: Attachment) => {
    setItem((prev) => ({
      ...prev,
      attachments: [...prev.attachments, attachment],
    }));
  };

  // Same four sources placed directly under each field's text box, above its
  // attachment list — a full-width row of one-word buttons rather than a
  // toolbar icon. `defaultPrivate` is false under Description, true under
  // the Private note, matching each field's own default attachment privacy.
  const uploadRow = (defaultPrivate: boolean) => canEdit ? (
    <div
      className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"
      data-tour={defaultPrivate ? undefined : "item-upload"}
    >
      <FileUpload
        variant="button"
        fullWidth
        meetingId={meetingId}
        sectionId={sectionId}
        itemId={item.id}
        sectionIsPrivate={sectionIsPrivate}
        itemIsPrivate={item.isPrivate}
        defaultPrivate={defaultPrivate}
        onUploadComplete={showAttachmentConfirmation}
        reviewWhileProcessing={uploadReview}
        tenantId={tenantId}
        fileWritesTo={fileWritesTo}
        hostedStorageConfigured={hostedStorageConfigured}
        googleDriveConfigured={googleDriveConfigured}
        driveUploadsEnabled={driveUploadsEnabled}
      />
      <DrivePickerUpload
        variant="button"
        fullWidth
        meetingId={meetingId}
        sectionId={sectionId}
        itemId={item.id}
        pickerConfig={drivePickerConfig}
        sectionIsPrivate={sectionIsPrivate}
        itemIsPrivate={item.isPrivate}
        defaultPrivate={defaultPrivate}
        onUploadComplete={showAttachmentConfirmation}
        fileWritesTo={fileWritesTo}
        driveUploadsEnabled={driveUploadsEnabled}
        googleDriveConfigured={googleDriveConfigured}
      />
      <LinkAttachmentInput
        variant="button"
        fullWidth
        meetingId={meetingId}
        sectionId={sectionId}
        itemId={item.id}
        sortOrder={item.attachments.length}
        defaultPrivate={defaultPrivate}
        onLinkAdded={addLinkAttachment}
      />
      <HtmlPasteInput
        variant="button"
        fullWidth
        meetingId={meetingId}
        sectionId={sectionId}
        itemId={item.id}
        sortOrder={item.attachments.length}
        onPasteAdded={addLinkAttachment}
      />
    </div>
  ) : undefined;


  const removeAttachment = async (attachmentId: string) => {
    const index = item.attachments.findIndex((a) => a.id === attachmentId);
    // Already gone locally: a second click on the trash while the first DELETE
    // is on its way. Nothing to do, and no second DELETE.
    if (index === -1) return;
    setAttachmentError(null);
    const removed = item.attachments[index];
    setItem((prev) => ({ ...prev, attachments: prev.attachments.filter((a) => a.id !== attachmentId) }));
    try {
      await api.attachments.delete(meetingId, sectionId, item.id, attachmentId);
    } catch (err) {
      // It left the screen first; bring it back where it was rather than let a
      // failed delete look like a delete.
      setItem((prev) =>
        prev.attachments.some((a) => a.id === attachmentId)
          ? prev
          : { ...prev, attachments: [...prev.attachments.slice(0, index), removed, ...prev.attachments.slice(index)] },
      );
      setAttachmentError(`"${removed.fileName}" was not deleted. ${saveFailureMessage(err)}`);
    }
  };

  const reviewWriting = () => {
    setReviewWritingModalOpen(true);
    startReviewTransition(async () => {
      setWritingSuggestions(null);
      setWritingError(null);
      try {
        const res = await fetch(
          `${prefix}/api/meetings/${meetingId}/sections/${sectionId}/items/${item.id}/review-writing`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: item.title,
              description: item.description,
              recommendedAction: item.recommendedAction,
            }),
          }
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(json?.data?.suggestions)) {
          setWritingSuggestions(json.data.suggestions);
        } else {
          setWritingError(
            typeof json?.error === "string" && json.error ? json.error : "The AI review did not return a result."
          );
        }
      } catch (err) {
        console.error("[/api/review-writing] failed:", err);
        setWritingError(err instanceof Error && err.message ? err.message : "Request failed");
      }
    });
  };

  const applyReviewWritingChanges = (changes: Partial<Record<"title" | "description" | "recommendedAction", string>>) => {
    setItem({ ...item, ...changes });
    setReviewWritingModalOpen(false);
    setWritingSuggestions(null);
  };

  const currentStatusIndex = statusFlow.indexOf(item.status);
  const canAdvance = currentStatusIndex < statusFlow.length - 1;
  const canReturn = currentStatusIndex > 0;

  // The status flips on screen first. If the server refuses, flip it back and
  // say so beside the toggle — it must never keep claiming "Ready" for an item
  // the server still holds as a draft. One write at a time: two quick clicks
  // would send PUTs that can land in either order.
  const statusChange = useAsyncAction(async (newStatus: ItemStatus) => {
    const previous = item.status;
    setItem((prev) => ({ ...prev, status: newStatus }));
    try {
      await api.items.update(meetingId, sectionId, item.id, { status: newStatus });
    } catch (err) {
      setItem((prev) => ({ ...prev, status: previous }));
      throw new Error(
        `The status was not changed — the item is still ${statusConfig[previous].label.toLowerCase()}. ${saveFailureMessage(err)}`,
      );
    }
  });
  const statusError = statusChange.error;
  const statusBusy = statusChange.pending;
  const changeStatus = (newStatus: ItemStatus) => statusChange.run(newStatus);

  const advanceStatus = async () => {
    if (!canAdvance) return;
    await changeStatus(statusFlow[currentStatusIndex + 1]);
  };

  const returnStatus = async () => {
    if (!canReturn) return;
    await changeStatus(statusFlow[currentStatusIndex - 1]);
  };

  /**
   * Open the Generate Summary flow. Description only, now: the Private note's
   * three entry points (its toolbar robot, its mic, and its Generate Summary
   * button) all open the AI modal instead, which offers the same item-content
   * summary alongside dictation and lets the user pick a length.
   */
  const startSummaryRun = (target: "description" | "aiSummary") => {
    setSummaryTarget(target);
    summaryTargetRef.current = target;
    setGeneratedSummaryPreview(null);
    setSummaryGenerationError(null);
    skipChecksRef.current = false;
    setAttachmentChecks(
      (item.attachments ?? []).map((a) => ({ id: a.id, fileName: a.fileName, status: "queued" }))
    );
    setChecksPhase("checking");
    setGenerateSummaryModalOpen(true);
    setChecksRunId((n) => n + 1);
  };

  const summaryBusy = checksPhase === "checking" || checksPhase === "generating";

  /** Top chrome Save — write and stay on the page. */
  const saveAndStay = () => {
    startSaveTransition(async () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const snapshot = editableFields(item);
      try {
        await api.items.update(meetingId, sectionId, item.id, {
          title: item.title,
          description: item.description,
          recommendedAction: item.recommendedAction,
          recommendedActionType: item.recommendedActionType,
          aiSummary: item.aiSummary,
          status: item.status,
        });
        savedRef.current = snapshot;
        noteTitleSaved(item.title);
        setSaveError(null);
        setSaveState("saved");
        setTimeout(() => setSaveState("idle"), 2000);
      } catch (err) {
        setSaveError(saveFailureMessage(err));
        setSaveState("idle");
      }
    });
  };

  /** Footer Save — write and return to the meeting editor. */
  const saveAndExit = () => {
    startSaveTransition(async () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      try {
        await api.items.update(meetingId, sectionId, item.id, {
          title: item.title,
          description: item.description,
          recommendedAction: item.recommendedAction,
          recommendedActionType: item.recommendedActionType,
          aiSummary: item.aiSummary,
          status: item.status,
        });
        setSaveError(null);
        setSaveState("saved");
        // Brief confirm flash so the checkmark reads before we navigate.
        setTimeout(() => router.push(`${prefix}/meetings/${meetingId}/edit`), 600);
      } catch (err) {
        setSaveError(saveFailureMessage(err));
        setSaveState("idle");
      }
    });
  };

  const moveItem = () => {
    if (!move.sectionId) return;
    setMoveError(null);
    startMoveTransition(async () => {
      try {
        await api.items.update(meetingId, sectionId, item.id, { sectionId: move.sectionId });
        setSaveState("saved");
        const destinationMeeting = move.meetingId || meetingId;
        // For cross-meeting moves, swap the move modal for a confirmation modal
        // that tells the user they're about to land in a different meeting's
        // editor. Same-meeting moves redirect straight back to the editor.
        if (destinationMeeting !== meetingId) {
          const dest = move.meetings.find((m) => m.id === destinationMeeting);
          setShowMoveModal(false);
          setMoveConfirmation({
            meetingId: destinationMeeting,
            meetingTitle: dest?.title ?? "the destination meeting",
            meetingDate: dest?.date ?? "",
          });
          return;
        }
        setTimeout(() => router.push(`${prefix}/meetings/${destinationMeeting}/edit`), 600);
      } catch (err) {
        // Stay in the modal and say why. Closing it here made a failed move
        // look like a move that had not been attempted.
        setSaveState("idle");
        setMoveError(saveFailureMessage(err));
      }
    });
  };

  // Synced Save button visual — top chrome and footer share the same idle /
  // saving / saved cycle (including autosave). The footer label stays "Save"
  // always; progress is carried only by the icon (dashed spin → check).
  useEffect(() => {
    if (saveState === "saved") setSaveFlashId((n) => n + 1);
  }, [saveState]);

  const saveInFlight = isSaveTransitioning || saveState === "saving";
  const saveButtonBg = "var(--primary-900)";
  const saveButtonDisabled = saveInFlight || saveState === "saved";
  const saveGlyph =
    saveState === "saved" ? (
      <CircleCheckIcon key={saveFlashId} size={18} autoPlay />
    ) : saveInFlight ? (
      <CircleDashedIcon size={18} autoPlay />
    ) : (
      <SaveIcon ref={bottomSaveIconRef} size={18} />
    );

  // The grey tile the top row's buttons use, at the footer Save's type size.
  const secondaryActionClass =
    "inline-flex h-12 min-w-[5.5rem] items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-all duration-200 hover:brightness-95 active:scale-[0.97] disabled:opacity-60 disabled:active:scale-100";
  const secondaryActionStyle = {
    ...CHROME_BUTTON_STYLE,
    cursor: "pointer",
  } as const;

  const pubAttachments = item.attachments.filter((a) => !a.isPrivate);
  const privAttachments = item.attachments.filter((a) => a.isPrivate);


  // Wraps the row in the box + drag handle that SortableAttachmentList used
  // to render itself — see the comment on DragHandleProps for why that's now
  // this function's job instead of the shared list's.
  const attachmentRowContent = (attachment: Attachment, dragHandle: DragHandleProps | null) => {
    const lockedPrivate = effectivePrivate;
    const showPrivate = lockedPrivate || attachment.isPrivate;
    const isLink = attachment.mimeType === "text/html";
    return (
      // Drag handle and preview icon share one stretch row so the icon
      // sits on the same vertical center as the six dots. The grey fill
      // is a separate bottom-flush tab (inset from the top) painted behind the
      // icon — full-height rail looked like a sidebar, not a tab.
      <div className="attachment-preview-row flex items-stretch gap-2">
        {dragHandle && (
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              {...dragHandle.attributes}
              {...dragHandle.listeners}
              className="cursor-grab active:cursor-grabbing p-1 rounded touch-none"
              style={{ color: "var(--text-light)" }}
              title="Drag to reorder"
              aria-label="Drag to reorder attachment"
            >
              <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">
                <circle cx="3" cy="3" r="1.2" />
                <circle cx="9" cy="3" r="1.2" />
                <circle cx="3" cy="8" r="1.2" />
                <circle cx="9" cy="8" r="1.2" />
                <circle cx="3" cy="13" r="1.2" />
                <circle cx="9" cy="13" r="1.2" />
              </svg>
            </button>
          </div>
        )}
        {/* The tile's fill is a class, not an inline style, so it can stop at
            `md`: below that the card around the list is already the surface,
            and the ~107px this was spending on its own padding and fill is the
            difference between a filename you can read and two rows that both
            say "Gen…". Below `md` there's no fill to mark the tile's edges, so
            a border stands in for it — each attachment reads as its own pill
            instead of bleeding into the next. */}
        <div
          className={`flex w-full min-w-0 rounded-lg border border-border-light pl-2.5 md:border-0 md:pl-3 ${
            showPrivate ? "md:bg-[var(--private-bg)]" : "md:bg-[var(--surface-container-highest)]"
          }`}
        >
          {/* Square 40×40 rounded tile, the attachment preview icon —
              not stretched to the row's height
              (the row's height is set by the filename/description text next
              to it, so the tile is centered against that with self-center
              instead). A second, identical copy sits directly behind the
              real one; at rest they register as one flat icon, and on
              hover/focus they fan open into a small stack (front tile
              clockwise toward the top-right, back tile counter-clockwise
              toward the bottom-left and dimmed to read as an echo). Same
              animation as the add-item wizard's tile —
              see the .attachment-preview-* rules in the <style> block near
              the end of this component. Only the clickable case gets it:
              the plain-span branch below has nothing to click, so it stays a
              flat tile with no hover affordance. */}
          {canEdit && hasStoredBytes(attachment) ? (
            <button
              type="button"
              title="Preview file"
              onClick={() => setPreviewAttachment(attachment)}
              className="attachment-preview-trigger self-center shrink-0 inline-flex items-center justify-center w-10 h-10 rounded-lg border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="relative block w-10 h-10">
                <span
                  aria-hidden="true"
                  className="attachment-preview-tile attachment-preview-tile--back absolute inset-0 z-[1] inline-flex items-center justify-center w-10 h-10 rounded-lg text-white"
                  style={{ background: showPrivate ? "var(--private)" : "#6b7280" }}
                >
                  <ScanSearch size={22} />
                </span>
                <span
                  className="attachment-preview-tile attachment-preview-tile--front absolute inset-0 z-[2] inline-flex items-center justify-center w-10 h-10 rounded-lg text-white"
                  style={{ background: showPrivate ? "var(--private)" : "#6b7280" }}
                >
                  <ScanSearch size={22} />
                </span>
              </span>
            </button>
          ) : (
            <span
              className="self-center inline-flex items-center justify-center w-10 h-10 shrink-0 rounded-lg text-white"
              style={{ background: showPrivate ? "var(--private)" : "#6b7280" }}
            >
              <ScanSearch size={22} />
            </span>
          )}

          <div className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 md:px-3.5">
          {/* Name and description as text, not two bordered inputs parked in
              every row. Click opens the Edit Attachment dialog. */}
          {canEdit ? (
            <button
              type="button"
              title="Edit file name or description"
              onClick={() => {
                setAttachmentEditError(null);
                // Resume watching, don't reset, when reopening the same
                // attachment a still-outstanding generation belongs to —
                // otherwise the clobber guard in saveAttachmentEdit goes
                // stale and an unrelated Save can null out the summary.
                setSummaryPending(pendingSummaryAttachmentIdRef.current === attachment.id);
                setSummaryTimedOut(false);
                setEditingAttachment({
                  id: attachment.id,
                  fileName: attachment.fileName,
                  description: attachment.description ?? "",
                  isPrivate: attachment.isPrivate ?? false,
                  aiSummary: attachment.aiSummary,
                  // Stored files only: a link or pasted HTML has no page.
                  preview:
                    attachment.driveFileId || attachment.storageKey
                      ? {
                          url: `${prefix}/api/attachments/${attachment.id}/file`,
                          mimeType: attachment.mimeType ?? "",
                          fileSize: attachment.fileSize,
                        }
                      : null,
                });
              }}
              className="flex flex-col gap-0 flex-1 min-w-0 text-left rounded-lg -mx-1 px-1 py-0.5 transition-colors hover:bg-black/[0.06]"
            >
              <p className="w-full break-words font-medium text-[1rem] leading-snug text-foreground md:truncate">{attachment.fileName}</p>
              {/* Desktop only: on a phone the row is the filename, and a
                  truncated second line of description was costing height
                  without saying enough to be worth it. */}
              {attachment.description && (
                <p className="hidden w-full truncate text-[0.75rem] leading-snug text-muted-foreground md:block">{attachment.description}</p>
              )}
            </button>
          ) : (
            <div className="flex flex-col gap-0 flex-1 min-w-0 text-left">
              <p className="w-full break-words font-medium text-[1rem] leading-snug text-foreground md:truncate">{attachment.fileName}</p>
              {/* Desktop only: on a phone the row is the filename, and a
                  truncated second line of description was costing height
                  without saying enough to be worth it. */}
              {attachment.description && (
                <p className="hidden w-full truncate text-[0.75rem] leading-snug text-muted-foreground md:block">{attachment.description}</p>
              )}
            </div>
          )}

          {isLink && attachment.url && (
            <a
              href={attachment.url}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden md:block max-w-[12rem] truncate shrink-0"
              style={{ color: "var(--primary-600)", fontSize: "1rem" }}
              onClick={(e) => e.stopPropagation()}
            >
              {attachment.url}
            </a>
          )}

          {canEdit ? (
            <>
            {/* Same grey tile the text tools sit in. The padlock carries the
                privacy state on its own: open and grey when public, closed and
                burgundy when private. Desktop only — below `md` its ~79px is
                the single largest thing standing between the reader and the
                filename, so it collapses into the overflow drawer below. */}
            <div
              className={`${TOOLBAR_PILL_CLASS} max-md:hidden`}
              style={{ background: TOOLBAR_TILE_BACKGROUND }}
            >
              <button
                type="button"
                onClick={lockedPrivate ? undefined : () => toggleAttachmentPrivate(attachment.id)}
                disabled={lockedPrivate || privacyBusy.has(attachment.id)}
                className={`${TOOLBAR_BTN_CLASS} disabled:cursor-not-allowed`}
                style={{ color: showPrivate ? "var(--private)" : "var(--text)", border: "none", opacity: lockedPrivate ? 0.85 : 1 }}
                title={lockedPrivate ? privateTooltipText : attachment.isPrivate ? "Make Public" : "Make Private"}
                aria-label={showPrivate ? "Private attachment" : "Public attachment"}
              >
                {showPrivate ? <Lock className="w-4 h-4" strokeWidth={2} /> : <LockOpen className="w-4 h-4" strokeWidth={2} />}
              </button>
              <div className="w-px h-4 mx-0.5 shrink-0" style={{ background: "var(--border)" }} />
              <button
                type="button"
                onClick={() => removeAttachment(attachment.id)}
                className={TOOLBAR_BTN_DANGER_CLASS}
                style={{ color: "var(--text)", border: "none", cursor: "pointer" }}
                title="Delete attachment"
                aria-label="Delete attachment"
              >
                <Trash2 className="w-4 h-4" strokeWidth={2} />
              </button>
            </div>

            {/* Mobile: one target instead of two, opening the same bottom
                sheet the Tools and Print menus use. Above `md` the trigger is
                hidden, so ResponsiveMenu's popover branch is never reached. */}
            <ResponsiveMenu
              open={openAttachmentMenu === attachment.id}
              onOpenChange={(o) => setOpenAttachmentMenu(o ? attachment.id : null)}
              title={`Options for ${attachment.fileName}`}
              trigger={
                <button
                  type="button"
                  aria-label={`Options for ${attachment.fileName}`}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-black/[0.06] md:hidden"
                  style={{ color: "var(--text-muted)", border: "none", cursor: "pointer" }}
                >
                  <MoreHorizontal className="size-[18px]" strokeWidth={2} />
                </button>
              }
            >
              <div className="pb-1">
                <p
                  className={`line-clamp-2 px-4 pt-1 text-[1rem] font-medium text-foreground ${
                    attachment.description ? "" : "pb-2"
                  }`}
                >
                  {attachment.fileName}
                </p>
                {attachment.description && (
                  <p className="line-clamp-2 px-4 pb-2 pt-0.5 text-[0.75rem] text-muted-foreground">
                    {attachment.description}
                  </p>
                )}
                <button
                  type="button"
                  disabled={lockedPrivate}
                  onClick={() => {
                    if (lockedPrivate) return;
                    setOpenAttachmentMenu(null);
                    toggleAttachmentPrivate(attachment.id);
                  }}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-[1rem] font-medium transition-colors hover:bg-[var(--surface)] disabled:cursor-not-allowed disabled:opacity-60"
                  style={{ border: "none", background: "transparent", color: "var(--text)" }}
                >
                  {showPrivate ? (
                    <LockOpen className="size-4 shrink-0" strokeWidth={2} />
                  ) : (
                    <Lock className="size-4 shrink-0" strokeWidth={2} />
                  )}
                  {showPrivate ? "Make public" : "Make private"}
                </button>
                {lockedPrivate && (
                  <p className="px-4 pb-1 text-[0.75rem]" style={{ color: "var(--text-light)" }}>
                    {privateTooltipText}
                  </p>
                )}
                <div className="mx-4 h-px" style={{ background: "var(--border-light)" }} />
                <button
                  type="button"
                  onClick={() => {
                    setOpenAttachmentMenu(null);
                    removeAttachment(attachment.id);
                  }}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left text-[1rem] font-medium transition-colors hover:bg-[var(--surface)]"
                  style={{ border: "none", background: "transparent", color: "var(--danger)" }}
                >
                  <Trash2 className="size-4 shrink-0" strokeWidth={2} />
                  Delete attachment
                </button>
              </div>
            </ResponsiveMenu>
            </>
          ) : showPrivate ? (
            <span
              className="inline-flex items-center gap-1.5 shrink-0 px-2 py-1 rounded-md"
              style={{ fontSize: "0.75rem", fontWeight: 500, backgroundColor: "var(--private-bg)", color: "var(--private)", border: "1px solid var(--private)" }}
            >
              <Lock className="w-3 h-3" strokeWidth={2} />
              Private
            </span>
          ) : null}
          </div>
        </div>
      </div>
    );
  };

  return (
    // `data-content-column` is the drawer's measuring point: it decides
    // whether to push this page aside by asking where this box starts, and
    // leaves it alone when the drawer already fits in the margin beside it.
    <ContentReveal
      data-content-column
      /* No top padding: it lives on the sticky header instead, so the gap above
         the title scrolls under the header rather than leaving a bare strip. */
      className="max-w-5xl mx-auto px-4 md:px-8 pb-6 md:pb-10"
    >
      {/* The shared editor header — same component, same row and same tiles as
          agenda edit and draft minutes.

          The meeting is identified by the date tile at the head of the action
          group. That replaced two lines of breadcrumb ("{meeting} · {date}"
          over the section name) and, briefly, a full-width meeting strip: the
          time and location they carried were never actionable from inside an
          item, and the item's own number already says which section it is in.
          The full meeting title is on the tile's tooltip for the district that
          meets twice in one day.

          No edge of its own — the title field below docks under this block and
          owns it, so the hairline appears at the bottom of the pinned stack
          rather than in the middle of it. */}
      <EditorHeader
        className="mb-6"
        bleedClass="-mx-4 md:-mx-5"
        edge={false}
        title={canEdit ? "Edit Item" : "View Item"}
        backLabel="Back to meeting"
        closeLabel="Back to meeting"
        onLeave={leaveToMeeting}
        leaving={leave.pending || navigating}
        actions={
          <>
            <MeetingDateTile date={meetingDate} meetingTitle={meetingTitle} />
            {/* Owner — avatar (+ chevron for admins). Label lives
                in the menu. Same control is repeated next to Save in the footer. */}
            {(ownerName || isAdminOrAbove) && (
              isAdminOrAbove ? (
                <OwnerPickerDropdown
                  align="end"
                  ownerName={ownerName}
                  ownerImage={ownerImage}
                  currentOwnerId={item.createdBy}
                  candidates={ownerCandidates}
                  onAssign={(id) => { void assignOwner(id); }}
                  chromeLabel
                />
              ) : (
                <div
                  className="inline-flex h-12 shrink-0 items-center gap-1.5 rounded-lg px-2.5"
                  style={CHROME_BUTTON_STYLE}
                  title={`Owner: ${ownerName}`}
                >
                  <OwnerAvatar name={ownerName || "?"} image={ownerImage} />
                  <ChromeLabel>Owner</ChromeLabel>
                  <span className="sr-only">{ownerName}</span>
                </div>
              )
            )}
            {/* Move (draft/review) and Copy (published/archived) live up here
                so they aren't buried next to Save. Mutually exclusive by
                meeting status; same gates as the former footer buttons. */}
            {canMove && (sections.length > 1 || move.meetings.length > 1) && (
              <button
                type="button"
                aria-label="Move item"
                title="Move item"
                disabled={saveButtonDisabled}
                className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS, "disabled:opacity-40")}
                style={CHROME_BUTTON_STYLE}
                onClick={() => {
                  move.reset();
                  setShowMoveModal(true);
                }}
              >
                <SquareArrowUpIcon size={20} className={ICON_IN_LABELED_TILE} />
                <ChromeLabel>Move</ChromeLabel>
              </button>
            )}
            {canCopy && copy.meetings.length > 0 && (
              <button
                type="button"
                aria-label="Copy item"
                title="Copy item"
                data-tour="item-copy"
                className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS)}
                style={CHROME_BUTTON_STYLE}
                onClick={() => setShowCopyModal(true)}
              >
                <CopyIcon size={20} className={ICON_IN_LABELED_TILE} />
                <ChromeLabel>Copy</ChromeLabel>
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                aria-label={
                  saveState === "saved" ? "Saved" : saveInFlight ? "Saving" : "Save item"
                }
                title={
                  saveState === "saved" ? "Saved" : saveInFlight ? "Saving" : "Save item"
                }
                disabled={saveButtonDisabled}
                className={cn(CHROME_BUTTON_CLASS, CHROME_LABELED_CLASS, "disabled:opacity-100")}
                style={{
                  ...CHROME_BUTTON_STYLE,
                  color: saveState === "saved" ? "var(--success, #0a6c44)" : "var(--text)",
                }}
                onClick={saveAndStay}
                onMouseEnter={() => topSaveIconRef.current?.startAnimation()}
                onMouseLeave={() => topSaveIconRef.current?.stopAnimation()}
              >
                {saveState === "saved" ? (
                  <CircleCheckIcon key={saveFlashId} size={20} autoPlay />
                ) : saveInFlight ? (
                  <CircleDashedIcon size={20} autoPlay />
                ) : (
                  <SaveIcon ref={topSaveIconRef} size={20} />
                )}
                <ChromeLabel>
                  {saveState === "saved" ? "Saved" : saveInFlight ? "Saving" : "Save"}
                </ChromeLabel>
              </button>
            )}
          </>
        }
      >
        {/* Inside the sticky block so a failure at the top of the page is seen
            where the click was, not after scrolling to the bottom banner. */}
        {(leave.error || ownerError) && (
          <div
            role="alert"
            className="mt-3 flex items-start justify-between gap-3 rounded-lg px-4 py-3"
            style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "1rem" }}
          >
            <span>{leave.error ?? ownerError}</span>
            <button
              type="button"
              onClick={() => {
                leave.clearError();
                setOwnerError(null);
              }}
              aria-label="Dismiss"
              className="shrink-0 cursor-pointer"
              style={{ color: "var(--danger)", lineHeight: 1 }}
            >
              ✕
            </button>
          </div>
        )}
      </EditorHeader>

      {noticeLocked && (
        <div className="-mx-4 mb-4 md:-mx-5">
          <PublishedFreezeBanner
            scope="item"
            status={meetingStatus}
            collapsible
            icon={<Lock className="size-8" aria-hidden />}
            countdown={embargoFor({ status: meetingStatus, date: meetingDate, time: meetingTime })}
            className="mb-0 rounded-lg border-0"
          />
        </div>
      )}

      {/* Title — bordered field so it reads as editable. Draft/Ready sits
          inside the field on the right (desktop). Same -mx bleed as the
          Public / Private content washes below, and no inner horizontal
          padding, so the field is the same width as those tiles.

          It DOCKS: the field is sticky at the header's own height, so it rides
          up with the page and stops flush under the header instead of being
          swapped for a pinned copy of itself. That is why it stays a real,
          editable field the whole way — the title is the one thing on this page
          you keep checking against what you are writing below it — and it is
          also what makes the transition continuous. The header's bottom padding
          becomes the gap between the two, and the hairline below belongs to
          this block, fading in across the field's travel rather than snapping
          on the moment anything sticks. `pb-4` is the same 1rem as the
          Public / Private `gap-4`, painted on the sticky fill so content
          scrolling under the dock does not show through that gap. */}
      <div
        ref={titleDockRef}
        data-tour="item-details-form"
        className="sticky top-[calc(3.5rem+var(--editor-header-h,0px))] z-10 -mx-4 bg-surface pb-4 md:top-[var(--editor-header-h,0px)] md:-mx-5"
      >
        {sectionTitle && (
          // No inset: the number box's left edge lines up with the back
          // button above and the item title field's border below.
          <div
            className="mb-3 flex min-w-0 items-center gap-2.5 text-xl font-medium"
            style={{ color: sectionIsPrivate ? "var(--private)" : "var(--text-muted)" }}
          >
            {sectionPrefix && (
              // The agenda editor's number badge: blue rounded box.
              <span
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary font-medium leading-[0] text-primary-foreground"
                style={{ fontSize: editSize("sectionBadge") }}
              >
                <span className="leading-none translate-x-[0.5px]">{badgeLabel(sectionPrefix)}</span>
              </span>
            )}
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <span className="truncate">{sectionName || sectionTitle}</span>
              {sectionIsPrivate && (
                <Lock className="size-3.5 shrink-0" strokeWidth={2.4} aria-hidden />
              )}
            </span>
          </div>
        )}
        <div
          className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border px-3.5 py-2.5"
          style={{ background: "var(--card)" }}
        >
          {/* Delegates to `splitTitle` — the same parser every write path uses
              to derive a title's name — instead of a separately hand-rolled
              regex duplicated across this block. Three divergent regexes
              trying to agree on "what counts as a prefix" is exactly how the
              letter goes missing on save; there is now exactly one. */}
          {splitTitle(item.title).prefix && (
            <span
              className="shrink-0 text-xl font-semibold text-primary"
            >
              {splitTitle(item.title).prefix}.
            </span>
          )}
          <input
            ref={titleRef}
            type="text"
            value={splitTitle(item.title).name}
            onChange={(e) => {
              const { prefix } = splitTitle(item.title);
              setItem({ ...item, title: prefix ? `${prefix}. ${e.target.value}` : e.target.value });
            }}
            disabled={!canEdit || noticeLocked}
            title={noticeLocked ? "Locked: the item title is public notice on a posted agenda." : undefined}
            placeholder="Item title"
            className="min-w-0 flex-1 bg-transparent text-xl font-semibold text-primary placeholder:text-muted-foreground/50 focus:outline-none disabled:opacity-60"
          />
          {/* Desktop only — same pill as the agenda edit row (icon + label,
              rounded-lg), not the capsule switch. On a phone the title is the
              first thing on screen and status still lives on the agenda row. */}
          {canEdit && (() => {
            const isReady = item.status === "READY_TO_PUBLISH";
            return (
              <ItemStatusToggle
                ready={isReady}
                onToggle={() => void (isReady ? returnStatus() : advanceStatus())}
                disabled={statusBusy || (!isReady && !isAdminOrAbove)}
                className="hidden md:inline-flex"
                aria-label={isReady ? "Item is ready — tap to mark draft" : "Item is draft — tap to mark ready"}
                data-tour="item-status-toggle"
                title={
                  isReady
                    ? "Ready to publish. Click to send back to draft."
                    : isAdminOrAbove
                      ? "Still being worked on. Click to mark ready to publish."
                      : "Only admins and superusers can mark items as ready"
                }
              />
            );
          })()}
        </div>
        <StickyEdge />
      </div>
      {statusError && (
        <div
          role="alert"
          className="mt-3 flex items-start justify-between gap-3 rounded-lg px-4 py-3"
          style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "1rem" }}
        >
          <span>{statusError}</span>
          <button
            type="button"
            onClick={statusChange.clearError}
            aria-label="Dismiss"
            className="shrink-0 cursor-pointer"
            style={{ color: "var(--danger)", lineHeight: 1 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Status pipeline — hidden (toggle moved next to Review Writing) */}
      <div
        className="mb-6 hidden"
        data-tour="item-status-pipeline"
      >
        {/* Mobile: simplified status with current status + buttons */}
        <div className="flex md:hidden items-center justify-between gap-2">
          <button
            onClick={returnStatus}
            disabled={!canEdit || !canReturn}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg font-medium transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: "var(--text-muted)", color: "white", fontSize: "0.875rem" }}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Return
          </button>
          <span
            className="inline-flex items-center gap-1.5 font-semibold px-3 py-1.5 rounded-full"
            style={{
              background: statusConfig[item.status].bg,
              color: statusConfig[item.status].color,
              boxShadow: `0 0 0 2px ${statusConfig[item.status].dot}33`,
              fontSize: "1rem",
            }}
          >
            <span className="w-2 h-2 rounded-full" style={{ background: statusConfig[item.status].dot }} />
            {statusConfig[item.status].label}
          </span>
          <button
            onClick={advanceStatus}
            disabled={!canEdit || !canAdvance}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg font-medium text-white transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: "var(--primary-600)", fontSize: "0.875rem" }}
          >
            Advance
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
        {/* Desktop: full pipeline */}
        <div className="hidden md:flex items-center gap-4">
          <button
            onClick={returnStatus}
            disabled={!canEdit || !canReturn}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg font-medium transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed hover:shadow-md disabled:hover:shadow-none"
            style={{ background: "var(--text-muted)", color: "white", fontSize: "0.875rem" }}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Return
          </button>
          {statusFlow.map((s, idx) => {
            const cfg = statusConfig[s];
            const isCurrent = idx === currentStatusIndex;
            return (
              <div key={s} className="flex items-center">
                {idx > 0 && (
                  <svg
                    className="w-5 h-5 mr-2"
                    style={{ color: idx <= currentStatusIndex ? "var(--primary-300)" : "var(--border)" }}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    strokeWidth="2"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                )}
                <span
                  className="inline-flex items-center gap-1.5 font-semibold px-3 py-1.5 rounded-full transition-all duration-300 whitespace-nowrap"
                  style={{
                    background: isCurrent ? cfg.bg : "transparent",
                    color: isCurrent ? cfg.color : "var(--text-light)",
                    boxShadow: isCurrent ? `0 0 0 2px ${cfg.dot}33` : "none",
                    fontSize: "1rem",
                  }}
                >
                  {isCurrent && (
                    <span className="w-2 h-2 rounded-full" style={{ background: cfg.dot }} />
                  )}
                  {cfg.label}
                </span>
              </div>
            );
          })}
          <button
            onClick={advanceStatus}
            disabled={!canEdit || !canAdvance}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed hover:shadow-md disabled:hover:shadow-none"
            style={{ background: "var(--primary-600)", fontSize: "0.875rem" }}
          >
            Advance
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>

      {/* Public + private sections — spacing only, no boxed cards */}
      <div className="mb-6 grid grid-cols-1 gap-4">

        {/* Public content — soft sidebar grey wash so the block reads as a
            surface without a bordered card. Same grey as NAV_DEFAULT_BG. */}
        <div
          className="-mx-4 rounded-lg px-4 py-5 md:-mx-5 md:px-5"
          style={{ background: "var(--surface-container-low)" }}
        >
          <div data-qr-field="description">
            <SectionHeading>Public content</SectionHeading>
            <DescriptionEditor
              value={item.description}
              onChange={(html) => setItem({ ...item, description: html })}
              disabled={!canEdit}
              minHeight="calc(1.5rem + 3 * 1.625rem)"
              collapseToLines={5}
              contentBordered
              mergeLabelIntoToolbar
              toolsRadius={TOOLBAR_RADIUS_LG}
              toolbarButtonRadiusClass="rounded-lg"
              headerLabel={<FieldLabel>Description</FieldLabel>}
              onGenerate={
                canEdit && isAdminOrAbove && isProEnabled && aiItemSummaryEnabled
                  ? () => startSummaryRun("description")
                  : undefined
              }
              generating={summaryBusy && summaryTarget === "description"}
              // Condense uses a public-agenda prompt (target "description"):
              // neutral voice, no students or private individuals.
              dictation={
                canEdit
                  ? {
                      condense:
                        isAdminOrAbove && isProEnabled && aiItemSummaryEnabled
                          ? (transcript, targetWords) =>
                              api.items
                                .summarizeNote(meetingId, sectionId, item.id, {
                                  source: "dictation",
                                  target: "description",
                                  transcript,
                                  targetWords,
                                })
                                .then((r) => r.html)
                          : undefined,
                    }
                  : undefined
              }
            />
            {uploadRow(false)}
          </div>
          {(attachmentError || reorderError) && (
            <div
              role="alert"
              className="mt-4 flex items-start justify-between gap-3 rounded-lg px-4 py-3"
              style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "1rem" }}
            >
              <span>{attachmentError ?? reorderError}</span>
              <button
                type="button"
                onClick={() => {
                  setAttachmentError(null);
                  setReorderError(null);
                }}
                aria-label="Dismiss"
                className="shrink-0 cursor-pointer"
                style={{ color: "var(--danger)", lineHeight: 1 }}
              >
                ✕
              </button>
            </div>
          )}
          {pubAttachments.length > 0 && (
            <div className="mt-5" data-tour="item-attachments">
              <SortableAttachmentList
                listId={`dnd-pub-${item.id}`}
                attachments={pubAttachments}
                canEdit={canEdit}
                justMovedId={justMovedId}
                onReorder={(reordered) => persistAttachmentOrder(false, reordered)}
                renderRow={attachmentRowContent}
                keepMobileGap
              />
            </div>
          )}
        </div>

        {/* Private content */}
          <>
          <div
            data-tour="item-private-content"
            className="-mx-4 rounded-lg px-4 py-5 md:-mx-5 md:px-5"
            style={{
              background: "var(--private-bg-soft)",
            }}
          >
            {/* mb-3 matches uploadRow's mt-3 so Recommended Action → Private
                note spacing equals Private note → upload buttons. */}
            <div className="mb-3">
              <SectionHeading tone="private">
                Private content
                <Lock className="size-3.5 shrink-0" strokeWidth={2.4} aria-hidden />
              </SectionHeading>
              {/* Same attached-header field as Description / Private note:
                  label + Motion/Statement/Attendance sit inside the bordered
                  box as its header, divided from the writing area by a
                  border-bottom rather than floating above as a separate pill.
                  Constant fontWeight — bolding the selected segment
                  re-measured the tile and nudged the row. Mobile still splits
                  the label onto its own line so "Attendance" isn't clipped. */}
              <div
                className="overflow-hidden"
                style={{
                  border: "1px solid var(--border)",
                  background: "var(--card)",
                  borderRadius: TOOLBAR_RADIUS_LG,
                }}
              >
                <div
                  className="flex flex-col gap-1.5 px-3 py-2 md:flex-row md:flex-wrap md:items-center md:gap-2 md:py-1.5"
                  style={{ borderBottom: "1px solid var(--border)", background: TOOLBAR_TILE_BACKGROUND }}
                >
                  <div className="md:hidden">
                    <FieldLabel tone="private">Recommended Action</FieldLabel>
                  </div>
                  <div className="flex min-w-0 max-w-full items-center gap-0.5">
                    <div className="hidden items-center gap-0.5 md:flex">
                      <FieldLabel tone="private">Recommended Action</FieldLabel>
                      {canEdit && (
                        <div className="mx-1.5 h-4 w-px shrink-0" style={{ background: "var(--border)" }} />
                      )}
                    </div>
                    {canEdit && (
                      <div className="flex h-8 min-w-0 items-center gap-0.5 overflow-x-auto">
                        {(RECOMMENDED_ACTION_TYPES as readonly RecommendedActionType[]).map((t) => {
                          const checked = (item.recommendedActionType ?? "MOTION") === t;
                          const labels: Record<RecommendedActionType, string> = {
                            MOTION: "Motion",
                            STATEMENT: "Statement",
                            ROLL_CALL: "Attendance",
                          };
                          return (
                            <button
                              key={t}
                              type="button"
                              aria-pressed={checked}
                              onClick={() => setItem({ ...item, recommendedActionType: t })}
                              className={`${TOOLBAR_BTN_CLASS} font-medium transition-all active:scale-95`}
                              style={{
                                fontSize: "0.75rem",
                                fontWeight: 500,
                                background: checked ? "rgba(0,0,0,0.08)" : undefined,
                                color: "var(--text)",
                                border: "none",
                                cursor: "pointer",
                              }}
                            >
                              {labels[t]}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
                <textarea
                  ref={recommendedActionRef}
                  value={item.recommendedAction}
                  onChange={(e) => setItem({ ...item, recommendedAction: e.target.value })}
                  disabled={!canEdit}
                  rows={2}
                  placeholder={
                    (item.recommendedActionType ?? "MOTION") === "STATEMENT"
                      ? "e.g. The board recognizes…"
                      : (item.recommendedActionType ?? "MOTION") === "ROLL_CALL"
                      ? "e.g. Roll call to establish quorum"
                      : // Two lines (rows={2} leaves room for both): what filling
                        // the field does, then the example. Minutes Mode draws
                        // the vote grid only for a motion with this text set.
                        "Adding text here creates the motion tracker in minutes.\ne.g. Motion to approve as presented"
                  }
                  className="w-full min-w-0 border-0 bg-transparent px-4 py-3 leading-relaxed transition-colors resize-none disabled:opacity-60 focus:outline-none focus:ring-0"
                  style={{ color: "var(--text)", fontSize: "1rem", overflow: "hidden", minHeight: "3.25rem" }}
                />
              </div>
            </div>
            <div data-qr-field="aiSummary">
              {/* Same field the add-item composer calls "Private note"
                  (both write `aiSummary`); always editable here — AI Summary
                  Maker only gates the robot/mic/Generate buttons below. */}
              <DescriptionEditor
                value={item.aiSummary ?? ""}
                onChange={(html) => setItem({ ...item, aiSummary: html })}
                disabled={!canEdit}
                placeholder="Background the board needs that shouldn&rsquo;t be on the public agenda…"
                minHeight="calc(1.5rem + 3 * 1.625rem)"
                collapseToLines={5}
                contentBordered
                mergeLabelIntoToolbar
                toolsRadius={TOOLBAR_RADIUS_LG}
                toolbarButtonRadiusClass="rounded-lg"
                headerLabel={<FieldLabel tone="private">Private Note</FieldLabel>}
                // The robot opens the write-with-AI modal; the mic dictates
                // straight into the note (see `dictation` below).
                onGenerate={
                  canEdit && isAdminOrAbove && isProEnabled && aiItemSummaryEnabled
                    ? () => setNoteAiOpen(true)
                    : undefined
                }
                generating={false}
                // Dictation is on-device and sends nothing, so it needs only
                // edit rights. Condensing what was dictated is the AI step and
                // keeps the same gate as the robot.
                dictation={
                  canEdit
                    ? {
                        condense:
                          isAdminOrAbove && isProEnabled && aiItemSummaryEnabled
                            ? (transcript, targetWords) =>
                                api.items
                                  .summarizeNote(meetingId, sectionId, item.id, {
                                    source: "dictation",
                                    transcript,
                                    targetWords,
                                  })
                                  .then((r) => r.html)
                            : undefined,
                      }
                    : undefined
                }
              />
              {uploadRow(true)}
            </div>
            {privAttachments.length > 0 && (
              <div className="mt-5" data-tour="item-attachments">
                <SortableAttachmentList
                  listId={`dnd-priv-${item.id}`}
                  attachments={privAttachments}
                  canEdit={canEdit}
                  justMovedId={justMovedId}
                  onReorder={(reordered) => persistAttachmentOrder(true, reordered)}
                  renderRow={attachmentRowContent}
                  keepMobileGap
                />
              </div>
            )}
          </div>
          <TargetedReviewTabs
            meetingId={meetingId}
            sectionId={sectionId}
            itemId={item.id}
            prefix={prefix}
            canEdit={canEdit}
            isSuperuser={isSuperuser}
            isProEnabled={isProEnabled}
            aiTargetedReviewEnabled={aiTargetedReviewEnabled}
          />
          </>
      </div>

      {/* Save — same -mx bleed as the Public/Private content tiles, but no
          matching px, so Save sits on the tile's outer right edge rather than
          lining up with the padded content inside it. */}
      {canEdit && (
        <div
          className="-mx-4 mt-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-end md:-mx-5"
          data-tour="item-save"
        >
          <div className="flex w-full flex-wrap items-center justify-end gap-1 md:gap-2 sm:w-auto">
            {isProEnabled && isAdminOrAbove && reviewWritingEnabled && (
              <button
                onClick={reviewWriting}
                disabled={isReviewTransitioning}
                data-tour="item-review-writing"
                className={secondaryActionClass}
                style={secondaryActionStyle}
              >
                {isReviewTransitioning ? (
                  <svg className="size-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" /></svg>
                ) : (
                  <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                  </svg>
                )}
                <span className="hidden sm:inline">Review </span>Writing
              </button>
            )}
            <button
              onClick={saveAndExit}
              disabled={saveButtonDisabled}
              className="inline-flex h-12 min-w-[5.5rem] flex-1 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-white transition-all duration-200 active:scale-[0.97] disabled:opacity-100 disabled:active:scale-100 sm:flex-none"
              style={{
                background: saveButtonBg,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.boxShadow = "inset 0 0 0 999px rgba(255,255,255,0.12)";
                bottomSaveIconRef.current?.startAnimation();
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.boxShadow = "";
                bottomSaveIconRef.current?.stopAnimation();
              }}
            >
              {saveGlyph}
              Save
            </button>
          </div>
        </div>
      )}

      {canEdit && saveError && (
        <div
          role="alert"
          className="mt-3 rounded-lg px-4 py-3"
          style={{
            background: "var(--danger-bg)",
            color: "var(--danger)",
            fontSize: "1rem",
          }}
        >
          {saveError}
        </div>
      )}

      {noteAiOpen && (
        <PrivateNoteAiModal
          open={noteAiOpen}
          onOpenChange={setNoteAiOpen}
          initialSource="item"
          // The live editor value, not the saved row: condensing should act on
          // what the user is looking at, including unsaved typing or anything
          // their OS dictation just put there.
          currentNoteHtml={item.aiSummary ?? ""}
          // The item already exists on this page, so there is nothing to create.
          resolveTarget={async () => ({ meetingId, sectionId, itemId: item.id })}
          onSummarize={(target, payload) =>
            api.items.summarizeNote(target.meetingId, target.sectionId, target.itemId, payload)
          }
          // The "item" source is read off the stored row, so unsaved edits in
          // this editor have to land first or the model summarizes a stale
          // version of the item the user is looking at.
          syncBeforeItemRun={async (target) => {
            await api.items
              .update(target.meetingId, target.sectionId, target.itemId, {
                title: item.title,
                description: item.description,
                recommendedAction: item.recommendedAction,
                recommendedActionType: item.recommendedActionType,
              })
              .catch(() => {});
          }}
          // Appended, never replacing: the note may hold unsaved typing, and a
          // second run adds a thought rather than erasing the first. The editor
          // picks this up as an external change; the ordinary Save writes it.
          onInsert={(html, { replace }) =>
            setItem((prev) => ({
              ...prev,
              aiSummary: replace ? html : `${prev.aiSummary ?? ""}${html}`,
            }))
          }
        />
      )}

      {generateSummaryModalOpen && (
        <GenerateSummaryModal
          phase={checksPhase}
          checks={attachmentChecks}
          preview={generatedSummaryPreview}
          onPreviewChange={setGeneratedSummaryPreview}
          error={summaryGenerationError}
          onGenerateAnyway={() => { skipChecksRef.current = true; }}
          onCancel={() => {
            skipChecksRef.current = true;
            setGenerateSummaryModalOpen(false);
            setGeneratedSummaryPreview(null);
            setSummaryGenerationError(null);
            setAttachmentChecks([]);
            setChecksPhase("idle");
          }}
          onApply={() => {
            setItem((prev) =>
              summaryTarget === "description"
                ? { ...prev, description: generatedSummaryPreview ?? "" }
                : { ...prev, aiSummary: generatedSummaryPreview }
            );
            setGenerateSummaryModalOpen(false);
            setGeneratedSummaryPreview(null);
            setAttachmentChecks([]);
            setChecksPhase("idle");
          }}
        />
      )}

      {reviewWritingModalOpen && (
        <ReviewWritingModal
          suggestions={writingSuggestions}
          error={writingError}
          onRetry={reviewWriting}
          loading={isReviewTransitioning}
          currentValues={{
            title: item.title,
            description: item.description,
            recommendedAction: item.recommendedAction ?? "",
          }}
          onApply={applyReviewWritingChanges}
          onClose={() => { setReviewWritingModalOpen(false); setWritingSuggestions(null); setWritingError(null); }}
        />
      )}

      {(pendingAttachment || processingHead) && (
        <AttachmentConfirmModal
          attachment={pendingAttachment}
          processing={processingHead}
          previewFile={pendingAttachment?.file}
          previewUrl={pendingAttachment ? `${prefix}/api/attachments/${pendingAttachment.id}/file` : undefined}
          pendingCount={pendingTotal}
          edit={pendingEdit}
          onEditChange={setPendingEdit}
          itemIsPrivate={item.isPrivate === true}
          hasMorePending={hasMorePending}
          onCancel={cancelAttachment}
          onConfirm={confirmAttachment}
          error={attachmentConfirmError}
          confirming={confirmingAttachment}
          cancelling={cancellingAttachment}
          location={{ meetingId, sectionId, itemId: item.id }}
        />
      )}

      {showMoveModal && (
        <MoveModal
          meetingId={meetingId}
          sectionId={sectionId}
          meetings={move.meetings}
          targetMeetingId={move.meetingId}
          onTargetMeetingChange={move.changeMeeting}
          sections={move.sections}
          loadingSections={move.loadingSections}
          targetSectionId={move.sectionId}
          onTargetSectionChange={move.setSectionId}
          moving={isMoveTransitioning}
          error={moveError}
          onCancel={() => {
            setShowMoveModal(false);
            setMoveError(null);
          }}
          onMove={moveItem}
        />
      )}

      {moveConfirmation && (
        <MoveConfirmationModal
          confirmation={moveConfirmation}
          onOpenAgenda={(dest) => {
            setMoveConfirmation(null);
            router.push(`${prefix}/meetings/${dest}/edit`);
          }}
        />
      )}

      {showCopyModal && (
        <CopyModal
          meetings={copy.meetings}
          targetMeetingId={copy.meetingId}
          onTargetMeetingChange={copy.changeMeeting}
          sections={copy.sections}
          loadingSections={copy.loadingSections}
          targetSectionId={copy.sectionId}
          onTargetSectionChange={copy.setSectionId}
          copying={isCopyTransitioning}
          error={copyError}
          onCancel={() => {
            setShowCopyModal(false);
            setCopyError(null);
          }}
          onCopy={copyItem}
        />
      )}

      {copyConfirmation && (
        <CopyConfirmationModal
          confirmation={copyConfirmation}
          onOpenCopy={(dest, newItemId) => {
            setCopyConfirmation(null);
            router.push(`${prefix}/meetings/${dest}/items/${newItemId}`);
          }}
          onClose={() => setCopyConfirmation(null)}
        />
      )}

      {previewAttachment && (
        <AttachmentPreviewModal
          attachment={previewAttachment}
          onClose={() => setPreviewAttachment(null)}
        />
      )}

      {editingAttachment && (
      <EditAttachmentModal
        value={editingAttachment}
        onChange={setEditingAttachment}
        onClose={() => { setEditingAttachment(null); setAttachmentEditError(null); }}
        onSave={() => void saveAttachmentEdit()}
        privacyLocked={effectivePrivate}
        privacyLockedReason={privateTooltipText}
        onGenerate={canGenerateAttachment ? () => void generateAttachmentEdit() : undefined}
        generating={generatingAttachment}
        error={attachmentEditError}
        saving={savingAttachmentEdit}
        summaryPending={summaryPending}
        summaryTimedOut={summaryTimedOut}
      />
      )}

      <GuidedTour tourId="edit-item" steps={ITEM_TOUR_STEPS} eventName="start-tour" />

      {/* Attachment preview tile "fan" — kept here (not globals.css) since this markup
          is the only user in this component. */}
      <style>{`
        .attachment-preview-row {
          /* Rows sit close together (the list's own 0.5rem gap) and the
             back tile travels into that gap on fan-out — without this a
             hovered row's tile can be painted over by the next row's own
             background, since plain grid siblings paint in DOM order.
             :has() lifts the whole hovered row above its neighbors only
             while it's actually fanned out. */
          position: relative;
          z-index: 0;
        }
        .attachment-preview-row:has(.attachment-preview-trigger:hover),
        .attachment-preview-row:has(.attachment-preview-trigger:focus-visible) {
          z-index: 5;
        }
        .attachment-preview-tile {
          transition: transform 190ms cubic-bezier(0.22, 1, 0.36, 1),
            box-shadow 190ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .attachment-preview-tile--back {
          /* Ghost mode: always dimmed, but only visible once fanned out
             from under the front tile — at rest it's identically
             positioned and fully hidden underneath regardless of its own
             opacity. */
          opacity: 0.5;
          filter: saturate(0.65);
        }
        .attachment-preview-trigger:hover .attachment-preview-tile--front,
        .attachment-preview-trigger:focus-visible .attachment-preview-tile--front {
          transform: translate(3px, -3px) rotate(7deg);
          box-shadow: 0 4px 10px rgba(0, 0, 0, 0.22);
        }
        .attachment-preview-trigger:hover .attachment-preview-tile--back,
        .attachment-preview-trigger:focus-visible .attachment-preview-tile--back {
          transform: translate(-5px, 4px) rotate(-9deg);
        }
        @media (prefers-reduced-motion: reduce) {
          .attachment-preview-tile {
            transition: none;
          }
        }
      `}</style>
    </ContentReveal>
  );
}
