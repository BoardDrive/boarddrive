"use client";

import { Fragment, useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarDays,
  Clock,
  Eye,
  Loader2,
  MapPin,
  Mic,
  Phone,
  Pencil,
  Plus,
  Printer,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Button,
  MEETING_TILE_DATE_CAPTION,
  MEETING_TILE_DAY,
  MEETING_TILE_ICON,
  MEETING_TILE_ICON_STROKE,
  MEETING_TILE_DETAILS,
  MEETING_TILE_INFO,
  MEETING_TILE_LABEL,
  MEETING_TILE_TITLE,
} from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { boardAudioWindowOpen, canCallAboutMeeting } from "@/lib/permissions";
import { ApiError, createApi } from "@/lib/api-client";
import { timeTo12h, timeTo24h } from "@/lib/meeting-time";
import { MeetingStatus, MeetingType, Role, Template } from "@/lib/types";
import type { DashboardMeeting, ArchiveSearchResult } from "@/lib/db/queries";
// Only rendered inside the Archive tab, which Radix does not mount while
// inactive, and which only superusers get at all. Statically imported it pulled
// its whole card/menu/tooltip tree into the chunk every dashboard load parses.
const ArchiveMeetingTile = dynamic(() => import("@/app/(app)/archive/archive-meeting-tile"), {
  ssr: false,
});
import type { TourStep } from "@/components/guided-tour";
import { useRole } from "@/lib/role-context";
import type { SettingsReviewSummary } from "@/lib/settings-review";
import SettingsReviewBanner from "@/components/settings-review-banner";
import UpdateAvailableNotice from "@/components/update-available-notice";
import { SETTINGS_REVIEW_EXPAND_EVENT } from "@/lib/settings-review";
import { PublicEmbargoBar, usePublicEmbargo } from "@/components/public-embargo-bar";
import { useDownload } from "@/lib/use-download";
import { dispatchRouteSkeletonStart, progressWaitsForContent } from "@/lib/route-skeleton";
import { startProgress } from "@/lib/progress-bar";
import { usePacketOptionsPrefetch } from "@/lib/use-packet-options-prefetch";
import { useAgendaEditWarmup, agendaEditWarmupProps } from "@/lib/use-meeting-edit-prefetch";
import { isBoardNoticeAction } from "@/lib/email/board-notice";
import { ContentReveal } from "@/components/content-reveal";
import { ActiveUsersStrip } from "@/components/active-users-strip";
import type { RecentActiveUser } from "@/lib/recent-activity";
import MeetingPrintMenu from "@/app/(app)/meetings/[id]/edit/meeting-print-menu";
// Mounted only once a podcast is opened — see the `podcastPlayer &&` guard at
// its render site.
const PhoneBriefingDialog = dynamic(() => import("@/components/phone-briefing-dialog"), {
  ssr: false,
});
const PodcastPlayerModal = dynamic(() => import("./podcast-player-modal"), {
  ssr: false,
});

const BoardPacketOptionsModal = dynamic(
  () => import("@/components/board-packet-options-modal"),
  { ssr: false }
);

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

const DASHBOARD_TOUR_STEPS: TourStep[] = [
  {
    target: "_welcome",
    title: "Welcome to BoardDrive!",
    description:
      "This 60-second tour shows you where to find your meetings, open their agendas, and download PDFs. You can replay it any time from Help in the sidebar.",
  },
  {
    target: "nav-help-tour",
    title: "Help",
    description:
      "Help lives in the sidebar. It opens guides for your role, with Show me buttons that point at the exact control. Tour this page replays this walkthrough.",
    placement: "right",
  },
  {
    target: "nav-sidebar",
    title: "Navigation",
    description:
      "Use the sidebar to move between your Dashboard (upcoming meetings) and the Archive (every published meeting, searchable by keyword).",
    placement: "right",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER", "STAFF"],
  },
  {
    target: "nav-sidebar",
    title: "Navigation",
    description:
      "Use the sidebar to move between the Dashboard, the Archive, and Settings — where you manage users, templates, and meeting defaults.",
    placement: "right",
    requiresRole: ["SUPERUSER"],
  },
  {
    target: "nav-sidebar",
    title: "Navigation",
    description:
      "Use the sidebar to move between the Dashboard and the Archive of published meetings. District settings are managed by your superuser.",
    placement: "right",
    requiresRole: ["ADMIN"],
  },
  {
    target: "nav-user-menu",
    title: "Text Size & Account",
    description:
      "Drag the text-size slider to make text larger, or collapse the sidebar for more room. Click your name for account options, including Sign Out.",
    placement: "right",
  },
  {
    target: "dashboard-heading",
    title: "Dashboard",
    description:
      "This is your home base. Your next meeting is featured at the top, with the rest listed below in date order — click any to open its agenda.",
    placement: "bottom",
  },
  {
    target: "add-meeting-btn",
    title: "Create Meetings",
    description:
      "Click Add Meeting to create one from your default template or by copying a past meeting. New meetings start as drafts, and nothing is public until you publish.",
    placement: "bottom",
    requiresRole: ["SUPERUSER"],
  },
  {
    target: "upcoming-banner",
    title: "Next Meeting",
    description:
      "Your next meeting is featured at the top. Its square buttons open the agenda (View), the editor if you have access (Edit), and PDF downloads (Print).",
    placement: "bottom",
  },
  {
    target: "meeting-edit-btn",
    title: "Edit",
    description:
      "Click Edit to open the agenda editor — sections, items, attachments, and the Tools menu. On a published meeting, titles and order stay locked unless you unpublish.",
    placement: "bottom",
    requiresRole: ["SUPERUSER"],
  },
  {
    target: "meeting-edit-btn",
    title: "Edit",
    description:
      "Click Edit to open the agenda editor, where you can add and edit items and their attachments. Sections and meeting details are managed by your superuser.",
    placement: "bottom",
    requiresRole: ["ADMIN"],
  },
  {
    target: "meeting-edit-btn",
    title: "Edit",
    description:
      "Click Edit to open the agenda editor. You can add items to public sections and edit the items you created, including their attachments.",
    placement: "bottom",
    requiresRole: ["STAFF"],
  },
  {
    target: "meeting-view-btn",
    title: "View",
    description:
      "Click View to open the meeting. You'll see every section, item, recommended action, and attachment — board-only material is marked with a red Board only label and a lock.",
    placement: "bottom",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER"],
  },
  {
    target: "meeting-view-btn",
    title: "View",
    description:
      "Click View to read the agenda. Drafts are seen only by staff and admins, Review meetings also by the board members your district picks, and published meetings by everyone.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "ADMIN", "STAFF"],
  },
  {
    target: "meeting-print-btn",
    title: "Print",
    description:
      "Open Print to download the Public Agenda or the Board Agenda (with descriptions, recommended actions, and board-only sections). When the meeting's AI Summary is shared with you, it's here too.",
    placement: "top",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER"],
  },
  {
    target: "meeting-print-btn",
    title: "Print",
    description:
      "Open Print to download the Public or Board Agenda, and on the paid plan the Public or Board Packet — the agenda with its attachments in one PDF.",
    placement: "top",
    requiresRole: ["SUPERUSER", "ADMIN"],
  },
  {
    target: "meeting-print-btn",
    title: "Print",
    description:
      "Open Print to download the Public Agenda PDF for this meeting.",
    placement: "top",
    requiresRole: ["STAFF"],
  },
  {
    // Only on the page while the new-district settings review is (superusers
    // of a new district). The tile starts collapsed on a first visit; this
    // step opens it, and so does ending the tour early (openSettingsReview).
    target: "settings-review",
    title: "Review your district's settings",
    description:
      "Your district started with default settings. We've opened this checklist for you: meeting defaults, users, branding, public visibility, your default template, and AI file enhancements. Click any card to change it.",
    placement: "top",
    onEnter: () =>
      window.dispatchEvent(new CustomEvent(SETTINGS_REVIEW_EXPAND_EVENT)),
  },
];

/**
 * Opens the settings-review tile when the dashboard tour ends — finished, or
 * closed early with X, Skip Tour or Escape. Without this, someone who leaves
 * before the last step is left with the tile still collapsed from the
 * first-visit render. A no-op when the tile is not on the page.
 */
function openSettingsReviewOnTourEnd(target: string | null) {
  if (target === null) {
    window.dispatchEvent(new CustomEvent(SETTINGS_REVIEW_EXPAND_EVENT));
  }
}

const MEETING_TYPE_LABELS: Record<MeetingType, string> = {
  REGULAR: "Regular Meeting",
  SPECIAL: "Special Meeting",
  COMMITTEE: "Committee Meeting",
  COMMITTEE_OF_THE_WHOLE: "Committee of the Whole",
  NOTICE_OF_QUORUM: "Notice of Quorum",
};

// Tailwind needs literal class names (no dynamic `grid-cols-${n}` interpolation),
// so the mobile pill row's column count — which varies by how many of
// View/Edit/Podcast/Print actually render for this role+meeting — is looked
// up here rather than reserving a fixed number of columns with empty spans.
const PILL_GRID_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-5",
};

const statusConfig: Record<MeetingStatus, { label: string; variant: "warning" | "info" | "success" | "muted" }> = {
  DRAFT: { label: "Draft", variant: "warning" },
  REVIEW: { label: "Review", variant: "info" },
  PUBLISHED: { label: "Published", variant: "success" },
  ARCHIVED: { label: "Archived", variant: "muted" },
};

/**
 * A Link whose onClick calls stopPropagation (so the tile's own click-to-open
 * does not also fire) also hides the click from NavigationProgress's document
 * listener, so start the bar by hand. Edit routes hold it until their content
 * reveals; the view page just runs until the path changes.
 */
function startNavProgress(href: string) {
  startProgress(progressWaitsForContent(href) ? { awaitContentFor: href } : undefined);
}

function parseDateParts(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00");
  return {
    month: d.toLocaleDateString("en-US", { month: "short" }).toUpperCase(),
    day: d.getDate().toString().padStart(2, "0"),
    dayOfWeek: d.toLocaleDateString("en-US", { weekday: "long" }),
  };
}

function daysUntil(dateStr: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + "T00:00:00");
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

/** "Next meeting · in 10 days" — the hero's section label. */
function whenLabel(dateStr: string): string {
  const n = daysUntil(dateStr);
  if (n <= 0) return "today";
  if (n === 1) return "tomorrow";
  return `in ${n} days`;
}

/** Month heading on the meeting timeline; the year only when it isn't this one. */
function timelineMonthLabel(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  const month = d.toLocaleDateString("en-US", { month: "long" });
  return d.getFullYear() === new Date().getFullYear() ? month : `${month} ${d.getFullYear()}`;
}

/** Small uppercase section label (Next meeting / All meetings). */
const SECTION_LABEL = "text-xs font-semibold uppercase tracking-[.06em] text-text-light";

function formatPodcastDate(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="py-16 text-center text-text-muted">
      <CalendarDays className="mx-auto mb-3 size-14 text-border" strokeWidth={1} />
      <p className="text-base">{message}</p>
    </div>
  );
}

function SelectableCard({
  selected,
  onClick,
  title,
  subtitle,
}: {
  selected: boolean;
  onClick: () => void;
  title: string;
  subtitle?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-lg border px-4 py-3 text-left transition-colors",
        selected
          ? "border-primary-900 bg-primary-100"
          : "border-border bg-surface hover:bg-surface-warm"
      )}
    >
      <p className="text-sm font-medium text-text">{title}</p>
      {subtitle && <p className="text-xs text-text-muted">{subtitle}</p>}
    </button>
  );
}

/**
 * The `renderId` of the most recent payload this tab has mounted. Module scope
 * so it survives the component unmounting on navigation away and back — which
 * is precisely the trip that can return a cached payload.
 */
let lastRenderId: string | null = null;

export default function DashboardClient({
  meetings,
  role,
  recentArchived,
  aiItemSummaryEnabled,
  aiPodcastEnabled,
  aiPhoneBriefingEnabled = false,
  phoneBriefingStatuses = ["PUBLISHED"],
  callPhone,
  recentActiveUsers = [],
  settingsReview = null,
  renderId,
}: {
  meetings: DashboardMeeting[];
  role: Role;
  recentArchived: ArchiveSearchResult[];
  aiItemSummaryEnabled: boolean;
  aiPodcastEnabled: boolean;
  /** This user may request phone briefings (district switch + Settings allowlist). */
  aiPhoneBriefingEnabled?: boolean;
  /** Meeting statuses this viewer may be phoned about (see phoneBriefingStatuses). */
  phoneBriefingStatuses?: string[];
  /** The caller's number on file; undefined when unknown, so the dialog fetches it. */
  callPhone?: string | null;
  recentActiveUsers?: RecentActiveUser[];
  /** Set for a superuser of a new district who still owes the settings
   *  review; null hides the banner. See src/lib/settings-review.ts. */
  settingsReview?: {
    summary: SettingsReviewSummary;
    tenantId: string;
    initiallyCollapsed?: boolean;
  } | null;
  renderId: string;
}) {
  const router = useRouter();
  const { tenantSlug, isProEnabled } = useRole();
  const embargoFor = usePublicEmbargo();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [tab, setTab] = useState<"upcoming" | "archive">("upcoming");
  // Only superusers get the in-dashboard Archive toggle; everyone else (incl. board
  // members) uses the sidebar Archive link to see past meetings.
  const isSuperuser = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  // Board-capable roles see the Board agenda + packet options. Board agenda is
  // available on all plans; packets are Pro-only (gated separately by isProEnabled).
  const isBoardRole = role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN" || role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER";
  // Same floor MeetingPrintMenu uses for Board Agenda / Packets on the edit tile.
  const isAdminOrAbove = role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN";
  // Board-level viewer roles (no admin privileges) lose packet access and only
  // get the Meeting Summary print option when a meeting explicitly enables it.
  const isBoardMemberOnly = role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER";
  // aiItemSummaryEnabled / aiPodcastEnabled arrive as
  // props from the server render. They used to be useState(false) filled in by
  // a /api/config/public fetch on mount, which meant every Podcast and Summary
  // affordance was absent from the first paint and appeared a round trip later.
  // Staff and admins can edit agendas; board roles + staff can open the print/actions menu.
  const canEdit = role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN" || role === "STAFF";
  const canPrint = isBoardRole || role === "STAFF";
  const isPublicView = role === "PUBLIC" || role === "READER";
  // Who gets the Podcast button, once the feature is on and audio exists.
  //
  // GET /api/meetings/[id]/podcast-audio already serves admin-tier roles
  // regardless of podcastAudioVisibleToBoard — that toggle governs the BOARD's
  // access, and a superuser is the one who generates the audio and owns the
  // toggle. The dashboard was stricter than the API and hid a podcast a
  // superuser could already play, leaving no way to preview it before sharing.
  const canViewPodcast = (meeting: DashboardMeeting) => {
    if (!isProEnabled || !aiPodcastEnabled || !meeting.hasPodcastAudio) return false;
    // DRAFT is the API's own cutoff, so the button never appears on a meeting
    // whose audio would 404.
    if (isSuperuser) return meeting.status !== "DRAFT";
    // Board members/president: published, and explicitly shared with them.
    return (
      isBoardMemberOnly &&
      meeting.status === "PUBLISHED" &&
      meeting.podcastAudioVisibleToBoard &&
      boardAudioWindowOpen(meeting.date)
    );
  };
  // Who gets the Call tile: the people Settings picked (already folded into
  // aiPhoneBriefingEnabled), in a role that has a real user row to call, on a
  // meeting whose status this viewer may be phoned about — superusers at every
  // stage, board members where they can open the agenda. The call route
  // re-checks all of it.
  const canCallAbout = (meeting: DashboardMeeting) =>
    isProEnabled &&
    aiPhoneBriefingEnabled &&
    phoneBriefingStatuses.includes(meeting.status) &&
    canCallAboutMeeting(role, meeting.phoneBriefingVisibleToBoard, meeting.date);
  // Mobile pill row: how many tiles render for this meeting. Past four, the
  // labels don't fit a phone's width, so the row goes icon-only and the label
  // stays as the button's accessible name.
  const mobilePillCount = (meeting: DashboardMeeting, showPrint: boolean) =>
    1 +
    (canEdit ? 1 : 0) +
    (canViewPodcast(meeting) ? 1 : 0) +
    (canCallAbout(meeting) ? 1 : 0) +
    (showPrint ? 1 : 0);
  const mobilePillLabel = (meeting: DashboardMeeting, showPrint: boolean) =>
    mobilePillCount(meeting, showPrint) > 4 ? "sr-only" : MEETING_TILE_LABEL;
  const [phoneBriefingMeetingId, setPhoneBriefingMeetingId] = useState<string | null>(null);
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const [showNewMeeting, setShowNewMeeting] = useState(false);
  const [loadingNewMeeting, setLoadingNewMeeting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // Set only when the refusal is one a paid plan would lift.
  const [createUpgradeUrl, setCreateUpgradeUrl] = useState<string | null>(null);
  const [newMeeting, setNewMeeting] = useState({
    title: "Regular Meeting",
    date: "",
    time: "",
    location: "",
    type: "REGULAR" as MeetingType,
  });
  const [cloneSources, setCloneSources] = useState<
    { id: string; title: string; type: MeetingType; date: string; status: MeetingStatus }[]
  >([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  // "" = auto-resolve template, "t:{id}" = specific template, "{uuid}" = clone past meeting
  const [sourceValue, setSourceValue] = useState<string>("");
  const [showSourcePicker, setShowSourcePicker] = useState(false);

  // Hero section — every published meeting that has not happened yet, so a
  // published upcoming meeting always carries the dark date block. When none
  // is published, the single next upcoming meeting stands in, whatever its
  // status, so the hero is not empty while an agenda is being drafted.
  const upcomingHeroMeetings = useMemo(() => {
    const upcoming = meetings.filter((m) => daysUntil(m.date) >= 0);
    const published = upcoming.filter((m) => m.status === "PUBLISHED");
    if (published.length > 0) return published;
    return upcoming.slice(0, 1);
  }, [meetings]);
  const showUpcomingBanner = upcomingHeroMeetings.length > 0;
  const showActiveUsers = isSuperuser && recentActiveUsers.length > 0;

  // Best-guess label for the auto-resolved template (mirrors server resolution order)
  const autoTemplateLabel = useMemo(() => {
    const typeBound = templates.find((t) => t.meetingType === newMeeting.type);
    if (typeBound) return typeBound.name;
    const def = templates.find((t) => t.isDefault);
    if (def) return def.name;
    if (templates[0]) return templates[0].name;
    return MEETING_TYPE_LABELS[newMeeting.type] + " Template";
  }, [templates, newMeeting.type]);

  const sourceLabel = useMemo(() => {
    if (!sourceValue) return autoTemplateLabel;
    if (sourceValue.startsWith("t:")) {
      const tpl = templates.find((t) => t.id === sourceValue.slice(2));
      return tpl?.name ?? "Template";
    }
    const src = cloneSources.find((s) => s.id === sourceValue);
    return src ? `${src.date} — ${src.title}` : "Past Meeting";
  }, [sourceValue, templates, cloneSources, autoTemplateLabel]);

  const pastYearMeetings = useMemo(() => {
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - 1);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    return cloneSources.filter((s) => s.date >= cutoffStr);
  }, [cloneSources]);

  const { download: downloadPdf } = useDownload();
  const [packetOptions, setPacketOptions] = useState<{ id: string; mode: "board" | "public" } | null>(null);
  // Which Print surface is open (`${meetingId}:mobile` / `:desktop`). Hero and
  // list tiles each mount mobile + desktop triggers in different DOM branches,
  // so they cannot share one MeetingPrintMenu instance without flashing a menu
  // on a hidden button.
  const [printMenuKey, setPrintMenuKey] = useState<string | null>(null);
  const [podcastPlayer, setPodcastPlayer] = useState<{ id: string; title: string; date: string } | null>(null);
  const warmEdit = useAgendaEditWarmup(prefix);
  const { prefetch: prefetchPacketOptions, getPrefetched: getPrefetchedPacketOptions } =
    usePacketOptionsPrefetch(prefix);

  const printPanelClass =
    "w-[calc(100vw-2rem)] max-w-[calc(100vw-2rem)] border-border/50 p-0 md:w-max";
  const renderPrintMenu = (
    meetingId: string,
    surface: "mobile" | "desktop",
    opts?: { tourAttr?: boolean; className?: string; labelClass?: string },
  ) => {
    const key = `${meetingId}:${surface}`;
    // Board members get the summary only where the meeting shares it with them
    // (the same flag summary-pdf enforces); superusers always see it.
    const meeting = meetings.find((m) => m.id === meetingId);
    const summaryShared = isBoardRole && !!meeting?.aiSummaryVisibleToBoard && meeting.status === "PUBLISHED";
    return (
      <MeetingPrintMenu
        open={printMenuKey === key}
        onOpenChange={(o) => {
          setPrintMenuKey(o ? key : null);
          if (o) prefetchPacketOptions(meetingId);
        }}
        meetingId={meetingId}
        isAdminOrAbove={isAdminOrAbove}
        showBoardAgenda={isBoardRole}
        showSummaryPdf={(isSuperuser || summaryShared) && aiItemSummaryEnabled}
        hasApprovedMinutes={false}
        onSelectPacket={(mode) => setPacketOptions({ id: meetingId, mode })}
        triggerClass=""
        panelClass={printPanelClass}
        menuAlign="end"
        customTrigger={
          <Button
            variant="soft"
            size={surface === "mobile" ? "tileSm" : "tile"}
            className={opts?.className}
            {...(opts?.tourAttr ? { "data-tour": "meeting-print-btn" } : {})}
            aria-label="Print"
            onClick={(e) => e.stopPropagation()}
            onPointerEnter={() => prefetchPacketOptions(meetingId)}
          >
            <Printer className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
            <span className={opts?.labelClass ?? MEETING_TILE_LABEL}>Print</span>
          </Button>
        }
      />
    );
  };

  // Stale-while-revalidate: with staleTimes.dynamic set (next.config.ts), a
  // repeat visit renders instantly from the client router cache — which may be
  // up to 30s old. Re-render the route in the background once the dashboard
  // has settled, so a stale render quietly patches itself with fresh data
  // instead of staying stale for the TTL. router.refresh() is a non-blocking
  // transition: current UI (and client state) stays put until the new payload
  // arrives.
  //
  // Gated on the payload actually being a replay. This used to run
  // unconditionally, which meant a COLD load — bookmark, refresh, login
  // redirect, typed URL — re-rendered the whole route ~1.5s after painting it,
  // re-running the auth resolve, both meeting queries and the capability
  // resolve to fetch data that was under a second old. That is the case the
  // stale-while-revalidate exists to avoid, not one it should double.
  //
  // `renderId` is minted per server render, so seeing the same one twice means
  // this mount was served the previous payload out of the router cache — the
  // only case with anything to revalidate. Clock-free on purpose: comparing a
  // server timestamp against Date.now() would put the decision at the mercy of
  // a skewed client clock, and skew in one direction disables revalidation
  // silently.
  useEffect(() => {
    if (lastRenderId === renderId) {
      const revalidate = () => router.refresh();
      const idle = window.requestIdleCallback?.(revalidate);
      const timer = idle === undefined ? window.setTimeout(revalidate, 1500) : null;
      return () => {
        if (idle !== undefined) window.cancelIdleCallback?.(idle);
        if (timer !== null) window.clearTimeout(timer);
      };
    }
    lastRenderId = renderId;
  }, [router, renderId]);

  // Warm the agenda editor as soon as the dashboard has settled, instead of
  // waiting for a hover: router.prefetch pulls the editor route's JS chunks
  // (shared across all meeting ids) into the browser, and the data warm-up
  // warms the /edit-data payload for the most likely Edit target — the next
  // upcoming meeting. This is what makes the first click fast, and the only
  // warm path at all on touch devices, which never hover. Hover/focus
  // prefetch below still covers every other meeting.
  useEffect(() => {
    if (!canEdit) return;
    const target = meetings.find((m) => daysUntil(m.date) >= 0) ?? meetings[0];
    if (!target) return;
    const warm = () => warmEdit(target.id);
    // requestIdleCallback keeps the warm-up off the dashboard's own critical
    // path; the timeout is the Safari fallback.
    const idle = window.requestIdleCallback?.(warm);
    const timer = idle === undefined ? window.setTimeout(warm, 1500) : null;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [canEdit, meetings, warmEdit]);

  // Arrival from the board notice email (src/lib/email/board-notice.ts):
  // `?meeting=<id>&open=<action>` performs what the member clicked, once, and
  // then drops the query so a refresh does not download the PDF again. The
  // routes behind each action run their own checks; this only avoids offering
  // something the tile itself would not show.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const meetingId = params.get("meeting");
    const action = params.get("open");
    if (!meetingId || !isBoardNoticeAction(action)) return;
    router.replace(`${prefix}/dashboard`, { scroll: false });

    const meeting = meetings.find((m) => m.id === meetingId);
    switch (action) {
      case "agenda": {
        // `version=public`: the sender chose the posted agenda for this email.
        const board = isBoardRole && params.get("version") !== "public";
        downloadPdf(
          `${prefix}/api/meetings/${meetingId}/agenda-pdf${board ? "?version=board" : ""}`,
          { label: board ? "Board Agenda" : "Agenda PDF" }
        );
        break;
      }
      case "summary":
        if (aiItemSummaryEnabled) {
          downloadPdf(`${prefix}/api/meetings/${meetingId}/summary-pdf`, { label: "Meeting Summary" });
        }
        break;
      case "podcast":
        if (meeting && canViewPodcast(meeting)) {
          setPodcastPlayer({ id: meeting.id, title: meeting.title, date: meeting.date });
        }
        break;
      case "call":
        if (meeting && canCallAbout(meeting)) setPhoneBriefingMeetingId(meeting.id);
        break;
    }
    // Once per arrival: the query is gone after the replace above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openNewMeetingModal = () => {
    // Open the modal immediately so the click gets an instant visual response,
    // then fetch defaults/templates/clone sources in the background — the
    // modal shows a loading indicator until they land instead of the button
    // appearing to do nothing while these requests are in flight.
    setNewMeeting({ title: "Regular Meeting", date: "", time: "", location: "", type: "REGULAR" });
    setSourceValue("");
    setCreateError(null);
    setCloneSources([]);
    setTemplates([]);
    setShowNewMeeting(true);
    setLoadingNewMeeting(true);

    Promise.allSettled([
      api.settings.get(),
      api.meetings.cloneSources(),
      api.templates.list(),
    ]).then(([settingsResult, sourcesResult, templatesResult]) => {
      if (settingsResult.status === "fulfilled") {
        const settings = settingsResult.value;
        setNewMeeting((prev) => ({
          ...prev,
          location: settings.defaultLocation || "",
          time: settings.defaultMeetingTime || "",
        }));
      }
      if (sourcesResult.status === "fulfilled") {
        setCloneSources(sourcesResult.value);
      }
      if (templatesResult.status === "fulfilled") {
        setTemplates(templatesResult.value);
      }
      setLoadingNewMeeting(false);
    });
  };

  const createMeeting = async () => {
    if (!newMeeting.title || !newMeeting.date || !newMeeting.time || !newMeeting.location) return;
    setCreating(true);
    setCreateError(null);
    setCreateUpgradeUrl(null);
    try {
      // Clone from past meeting — server copies sections + items in one call.
      if (sourceValue && !sourceValue.startsWith("t:")) {
        const cloned = await api.meetings.clone(sourceValue, {
          title: newMeeting.title,
          date: newMeeting.date,
          time: newMeeting.time,
          location: newMeeting.location,
          type: newMeeting.type,
          status: "DRAFT",
        });
        setShowNewMeeting(false);
        dispatchRouteSkeletonStart(`${prefix}/meetings/${cloned.id}/edit`);
        router.push(`${prefix}/meetings/${cloned.id}/edit`);
        return;
      }

      // Created and pre-populated from a template in one request. If a
      // specific template was chosen it is used; otherwise the server resolves
      // by meeting type (type-bound → default → first). Template application
      // is best-effort — the meeting is still created.
      const templateId = sourceValue.startsWith("t:") ? sourceValue.slice(2) : undefined;
      const meeting = await api.meetings.create({
        title: newMeeting.title,
        date: newMeeting.date,
        time: newMeeting.time,
        location: newMeeting.location,
        type: newMeeting.type,
        status: "DRAFT",
        applyTemplate: true,
        ...(templateId ? { templateId } : {}),
      });

      setShowNewMeeting(false);
      dispatchRouteSkeletonStart(`${prefix}/meetings/${meeting.id}/edit`);
      router.push(`${prefix}/meetings/${meeting.id}/edit`);
    } catch (err) {
      setCreating(false);
      setCreateError(err instanceof Error ? err.message : "Failed to create meeting");
      // A plan limit is the one create failure the district can act on
      // themselves, so it gets a way through rather than just a reason.
      setCreateUpgradeUrl(err instanceof ApiError ? (err.upgradeUrl ?? null) : null);
    }
  };

  // Exclude the hero meetings from the cards list below
  const activeMeetings = useMemo(() => {
    const heroIds = new Set(upcomingHeroMeetings.map((m) => m.id));
    return meetings.filter((m) => !heroIds.has(m.id));
  }, [meetings, upcomingHeroMeetings]);

  // The Archive tab is every published meeting in the window; the ones still
  // to come are already in the hero, so they are not listed a second time.
  const pastArchived = useMemo(
    () => recentArchived.filter((m) => daysUntil(m.date) < 0),
    [recentArchived],
  );

  return (
    <ContentReveal className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      {/* Header row */}
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-4">
        <div>
          {/* Same title as Edit Agenda, Edit Item and Minutes (EditorHeader) and the
              settings pages: display face, semibold, tight tracking, accent. */}
          <h1
            className="heading-accent font-semibold tracking-tight"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
            }}
            data-tour="dashboard-heading"
          >
            {role === "PUBLIC" ? "Public Meetings" : "Dashboard"}
          </h1>
        </div>
        {isSuperuser && (
          <Button
            onClick={openNewMeetingModal}
            data-tour="add-meeting-btn"
            className="w-full transition-transform active:scale-[0.97] md:w-auto md:shrink-0"
          >
            <Plus className="hidden size-4 md:block" strokeWidth={2.5} />
            Add Meeting
          </Button>
        )}
      </div>

      {/* Hero Cards — the published upcoming meetings. Superusers also get
          the active-since-yesterday avatars on this same heading row. */}
      {(showUpcomingBanner || showActiveUsers) && (
        <div className="mt-6 mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          {showUpcomingBanner && (
            <h2 className={SECTION_LABEL}>
              {upcomingHeroMeetings.length > 1
                ? "Next meetings"
                : `Next meeting · ${whenLabel(upcomingHeroMeetings[0].date)}`}
            </h2>
          )}
          {showActiveUsers && <ActiveUsersStrip users={recentActiveUsers} />}
        </div>
      )}
      {showUpcomingBanner && (
        <>
          <div className={upcomingHeroMeetings.length > 1 ? "space-y-3 md:space-y-5" : "space-y-3"}>
          {upcomingHeroMeetings.map((upcomingPublished, heroIdx) => {
        const parts = parseDateParts(upcomingPublished.date);
        const heroEditTile = (
          <Button asChild variant="tonal" size="tile">
            <Link
              href={`${prefix}/meetings/${upcomingPublished.id}/edit`}
              onClick={(e) => { e.stopPropagation(); startNavProgress(`${prefix}/meetings/${upcomingPublished.id}/edit`); }}
              aria-label="Edit agenda"
              {...(heroIdx === 0 ? { "data-tour": "meeting-edit-btn" } : {})}
              {...agendaEditWarmupProps(warmEdit, upcomingPublished.id)}
            >
              <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
              <span className={MEETING_TILE_LABEL}>Edit</span>
            </Link>
          </Button>
        );
        const heroEmbargo = embargoFor(upcomingPublished);
        return (
          <div
            key={upcomingPublished.id}
            className="relative"
            {...(heroIdx === 0 ? { "data-tour": "upcoming-banner" } : {})}
          >
          {/* Several published meetings share the "Next meetings" label, so
              each says its own "when" — same place and shape as the
              timeline's past-meeting tag. */}
          {upcomingHeroMeetings.length > 1 && (
            <span className="absolute -top-2.5 left-[124px] z-20 hidden rounded-full bg-primary-900 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[.06em] text-white md:inline">
              {whenLabel(upcomingPublished.date)}
            </span>
          )}
          <Card
            className={cn(
              "relative z-10 overflow-hidden",
              heroEmbargo && "rounded-br-none max-md:rounded-bl-none",
            )}
          >
            <div className="md:hidden w-full rounded-t-xl bg-primary-900 px-5 py-2.5 text-white">
              <span className="text-sm font-bold uppercase tracking-wide">
                {parts.dayOfWeek.slice(0, 3)}, {parts.month} {parts.day}
                {upcomingHeroMeetings.length > 1 && ` · ${whenLabel(upcomingPublished.date)}`}
              </span>
            </div>
            <div className="py-5 px-5 md:pl-0 md:pr-6 flex flex-wrap items-center gap-3 lg:gap-6">
              <div className="hidden md:flex shrink-0 self-stretch -my-6 items-stretch">
                <div className="flex w-[104px] shrink-0 flex-col items-center justify-center rounded-l-xl bg-primary-900 text-center text-white">
                  <p className={cn(MEETING_TILE_DATE_CAPTION, "text-white/70")}>
                    {parts.month}
                  </p>
                  <p className={MEETING_TILE_DAY}>
                    {parts.day}
                  </p>
                  <p className={cn(MEETING_TILE_DATE_CAPTION, "text-white/65")}>
                    {parts.dayOfWeek.slice(0, 3)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2 pl-5">
                  {canEdit && (
                    upcomingPublished.status === "PUBLISHED" ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{heroEditTile}</TooltipTrigger>
                        <TooltipContent>Caution: meeting is published</TooltipContent>
                      </Tooltip>
                    ) : (
                      heroEditTile
                    )
                  )}
                  <Button asChild variant="soft" size="tile">
                    <Link
                      href={`${prefix}/meetings/${upcomingPublished.id}`}
                      onClick={(e) => { e.stopPropagation(); startNavProgress(`${prefix}/meetings/${upcomingPublished.id}`); }}
                      aria-label="View agenda"
                      {...(heroIdx === 0 ? { "data-tour": "meeting-view-btn" } : {})}
                      onPointerEnter={() => router.prefetch(`${prefix}/meetings/${upcomingPublished.id}`)}
                      onFocus={() => router.prefetch(`${prefix}/meetings/${upcomingPublished.id}`)}
                    >
                      <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={MEETING_TILE_LABEL}>View</span>
                    </Link>
                  </Button>
                </div>
              </div>

              <div className={cn(MEETING_TILE_INFO, "flex-1")}>
                  <Link
                    href={
                      upcomingPublished.status === "DRAFT" && canEdit
                        ? `${prefix}/meetings/${upcomingPublished.id}/edit`
                        : `${prefix}/meetings/${upcomingPublished.id}`
                    }
                    className={cn(MEETING_TILE_TITLE, "block truncate hover:underline")}
                    onClick={(e) => {
                      e.stopPropagation();
                      startNavProgress(
                        upcomingPublished.status === "DRAFT" && canEdit
                          ? `${prefix}/meetings/${upcomingPublished.id}/edit`
                          : `${prefix}/meetings/${upcomingPublished.id}`,
                      );
                    }}
                    {...(upcomingPublished.status === "DRAFT" && canEdit
                      ? agendaEditWarmupProps(warmEdit, upcomingPublished.id)
                      : {
                          onMouseEnter: () =>
                            router.prefetch(`${prefix}/meetings/${upcomingPublished.id}`),
                        })}
                  >
                    {upcomingPublished.title}
                  </Link>
                  <span className={cn("inline-flex items-center gap-1.5", MEETING_TILE_DETAILS)}>
                    {upcomingPublished.time && (
                      <>
                        <Clock className="size-4 shrink-0" strokeWidth={1.5} />
                        {upcomingPublished.time}
                      </>
                    )}
                    {(() => {
                      const sc = statusConfig[upcomingPublished.status];
                      if (!sc) return null;
                      return <Badge variant={sc.variant}>{sc.label}</Badge>;
                    })()}
                  </span>
                  {upcomingPublished.location && (
                    <span className={cn("flex min-w-0 items-center gap-1", MEETING_TILE_DETAILS)}>
                      <MapPin className="size-4 shrink-0" strokeWidth={1.5} />
                      <span className="truncate" title={upcomingPublished.location}>{upcomingPublished.location}</span>
                    </span>
                  )}

                <div
                  className={cn(
                    "mt-4 grid w-full gap-2 md:hidden",
                    PILL_GRID_COLS[mobilePillCount(upcomingPublished, canPrint)]
                  )}
                >
                  {canEdit && (
                    <Button asChild variant="tonal" size="tileSm">
                      <Link
                        href={`${prefix}/meetings/${upcomingPublished.id}/edit`}
                        onClick={(e) => { e.stopPropagation(); startNavProgress(`${prefix}/meetings/${upcomingPublished.id}/edit`); }}
                        {...agendaEditWarmupProps(warmEdit, upcomingPublished.id)}
                      >
                        <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                        <span className={mobilePillLabel(upcomingPublished, canPrint)}>Edit</span>
                      </Link>
                    </Button>
                  )}
                  <Button asChild variant="soft" size="tileSm">
                    <Link
                      href={`${prefix}/meetings/${upcomingPublished.id}`}
                      onClick={(e) => { e.stopPropagation(); startNavProgress(`${prefix}/meetings/${upcomingPublished.id}`); }}
                      onPointerEnter={() => router.prefetch(`${prefix}/meetings/${upcomingPublished.id}`)}
                    >
                      <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={mobilePillLabel(upcomingPublished, canPrint)}>View</span>
                    </Link>
                  </Button>
                  {canViewPodcast(upcomingPublished) && (
                    <Button
                      variant="soft"
                      size="tileSm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPodcastPlayer({
                          id: upcomingPublished.id,
                          title: upcomingPublished.title,
                          date: upcomingPublished.date,
                        });
                      }}
                    >
                      <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={mobilePillLabel(upcomingPublished, canPrint)}>Podcast Briefing</span>
                    </Button>
                  )}
                  {canCallAbout(upcomingPublished) && (
                    <Button
                      variant="soft"
                      size="tileSm"
                      aria-label="Phone Briefing about this meeting"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPhoneBriefingMeetingId(upcomingPublished.id);
                      }}
                    >
                      <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={mobilePillLabel(upcomingPublished, canPrint)}>Phone Briefing</span>
                    </Button>
                  )}
                  {canPrint &&
                    renderPrintMenu(upcomingPublished.id, "mobile", {
                      tourAttr: heroIdx === 0,
                      labelClass: mobilePillLabel(upcomingPublished, canPrint),
                    })}
                </div>
              </div>

              {(canViewPodcast(upcomingPublished) || canCallAbout(upcomingPublished) || canPrint) && (
                <div className="hidden md:flex shrink-0 items-center gap-2">
                  {canViewPodcast(upcomingPublished) && (
                    <Button
                      variant="soft"
                      size="tile"
                      aria-label="Play Podcast Briefing"
                      onClick={() =>
                        setPodcastPlayer({
                          id: upcomingPublished.id,
                          title: upcomingPublished.title,
                          date: upcomingPublished.date,
                        })
                      }
                    >
                      <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={MEETING_TILE_LABEL}>Podcast Briefing</span>
                    </Button>
                  )}
                  {canCallAbout(upcomingPublished) && (
                    <Button
                      variant="soft"
                      size="tile"
                      aria-label="Phone Briefing about this meeting"
                      onClick={() => setPhoneBriefingMeetingId(upcomingPublished.id)}
                    >
                      <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                      <span className={MEETING_TILE_LABEL}>Phone Briefing</span>
                    </Button>
                  )}
                  {canPrint &&
                    renderPrintMenu(upcomingPublished.id, "desktop", {
                      tourAttr: heroIdx === 0,
                    })}
                </div>
              )}
            </div>
          </Card>
          {heroEmbargo && <PublicEmbargoBar countdown={heroEmbargo} radius="rounded-b-xl" />}
          </div>
        );
      })}
          </div>
        </>
      )}

      {/* Under the hero when there is one; a new district usually has no
          meetings yet, so otherwise it leads the page. */}
      <UpdateAvailableNotice className={showUpcomingBanner ? "mt-4" : "mt-6"} />

      {settingsReview && (
        <div className={showUpcomingBanner ? "mt-4" : "mt-6"}>
          <SettingsReviewBanner
            summary={settingsReview.summary}
            tenantId={settingsReview.tenantId}
            initiallyCollapsed={settingsReview.initiallyCollapsed}
          />
        </div>
      )}

      {/* Meeting cards section */}
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "upcoming" | "archive")}
        className={showUpcomingBanner || showActiveUsers ? "mt-6" : "mt-8"}
      >
        {/* Superusers get a tab toggle (Upcoming/Drafts vs recent Archive); everyone
            else just sees the upcoming/drafts list and uses the sidebar Archive link. */}
        {isSuperuser ? (
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className={SECTION_LABEL}>All meetings</h2>
            <TabsList>
              <TabsTrigger value="upcoming">Upcoming</TabsTrigger>
              <TabsTrigger value="archive">Archive</TabsTrigger>
            </TabsList>
          </div>
        ) : (
          activeMeetings.length > 0 && (
            <div className="flex items-center justify-between mb-4">
              <h2 className={SECTION_LABEL}>Upcoming</h2>
            </div>
          )
        )}

        <TabsContent value="upcoming">
        {/* The timeline: a rail down the left (desktop), a month heading
            wherever the month changes, and a dot per meeting — hollow for
            one still to come, amber for one past and not yet published. */}
        <div className="relative space-y-3 md:pl-11 md:before:absolute md:before:inset-y-1 md:before:left-[15px] md:before:w-0.5 md:before:rounded-full md:before:bg-border-light">
          {activeMeetings.map((meeting, idx) => {
            const newMonth =
              idx === 0 || activeMeetings[idx - 1].date.slice(0, 7) !== meeting.date.slice(0, 7);
            const parts = parseDateParts(meeting.date);
            const viewHref = `${prefix}/meetings/${meeting.id}`;

            const cardEditTile = (
              <Button
                variant="tonal"
                size="tile"
                onClick={(e) => {
                  e.stopPropagation();
                  const href = `${prefix}/meetings/${meeting.id}/edit`;
                  dispatchRouteSkeletonStart(href);
                  router.push(href);
                }}
                {...(idx === 0 ? { "data-tour": "meeting-edit-btn" } : {})}
                aria-label="Edit agenda"
                {...agendaEditWarmupProps(warmEdit, meeting.id)}
              >
                <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                <span className={MEETING_TILE_LABEL}>Edit</span>
              </Button>
            );

            const embargo = embargoFor(meeting);

            // `relative z-10` so the tile paints over the embargo bar tucked
            // beneath it (PublicEmbargoBar); its bottom-right corner squares off
            // so the bar's right edge lines up with it, and on mobile, where the
            // bar spans the full width, the bottom-left does too.
            const cardProps = {
              className: cn(
                "relative z-10 cursor-pointer overflow-hidden rounded-xl transition-shadow duration-200 hover:shadow-(--shadow-lg)",
                embargo && "rounded-br-none max-md:rounded-bl-none",
              ),
              onClick: () => {
                if (window.innerWidth < 768) return;
                startNavProgress(viewHref);
                router.push(viewHref);
              },
            };

            // Past and still not published: amber, so the timeline reads as
            // "this one is overdue" rather than "this one is coming up".
            const late = daysUntil(meeting.date) < 0 && meeting.status !== "PUBLISHED";
            const dateTone = late
              ? "bg-warning-bg text-warning"
              : "bg-surface-low text-primary-900";

            const mobileDateHeader = (
              <div className={cn("md:hidden w-full rounded-t-xl px-5 py-2.5", dateTone)}>
                <span className="text-sm font-bold uppercase tracking-wide">
                  {parts.dayOfWeek.slice(0, 3)}, {parts.month} {parts.day}
                  {late && " · not yet published"}
                </span>
              </div>
            );

            const desktopDateBlock = (
              <div className={cn("hidden md:flex w-[104px] shrink-0 flex-col items-center justify-center self-stretch rounded-l-xl text-center", dateTone)}>
                    {/* Same date-stack rhythm as the hero: caption line-height
                        plus 3px around the numeral. */}
                    <p className={cn(MEETING_TILE_DATE_CAPTION, "opacity-70")}>
                      {parts.month}
                    </p>
                    <p className={MEETING_TILE_DAY}>
                      {parts.day}
                    </p>
                    <p className={cn(MEETING_TILE_DATE_CAPTION, "opacity-65")}>
                      {parts.dayOfWeek.slice(0, 3)}
                    </p>
              </div>
            );

            const showListPrint = meeting.status === "PUBLISHED" && role !== "PUBLIC";
            const showListDesktopExtras =
              canViewPodcast(meeting) || canCallAbout(meeting) || showListPrint;

            const desktopActions = (
              <div className="hidden md:flex shrink-0 items-center gap-2 py-5 pl-5">
                {canEdit && (
                  meeting.status === "PUBLISHED" ? (
                    <Tooltip>
                      <TooltipTrigger asChild>{cardEditTile}</TooltipTrigger>
                      <TooltipContent>Caution: meeting is published</TooltipContent>
                    </Tooltip>
                  ) : (
                    cardEditTile
                  )
                )}
                <Button asChild variant="soft" size="tile">
                  <Link
                    href={`${prefix}/meetings/${meeting.id}`}
                    aria-label={meeting.status === "PUBLISHED" ? "View agenda" : "Preview agenda"}
                    {...(idx === 0 ? { "data-tour": "meeting-view-btn" } : {})}
                    onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                    onPointerEnter={() => router.prefetch(viewHref)}
                    onFocus={() => router.prefetch(viewHref)}
                  >
                    <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>View</span>
                  </Link>
                </Button>
              </div>
            );

            const tileBody = (
              <>
                  {/* Content — same split as the hero: mobile action grid is
                      md:hidden, desktop extras (podcast/call/print) live in a
                      hidden-md:flex cluster so Print is a plain size="tile"
                      button with no visibility classes fighting its square. */}
                  <div className="flex-1 min-w-0 flex flex-col md:flex-row md:flex-wrap md:items-center gap-4 px-5 py-5">
                  <div className={cn(MEETING_TILE_INFO, "flex-1")}>
                      <Link
                        href={viewHref}
                        onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                        className={cn(MEETING_TILE_TITLE, "hover:underline")}
                      >
                        {meeting.title}
                      </Link>
                      <span className={cn("inline-flex items-center gap-1.5", MEETING_TILE_DETAILS)}>
                        <Clock className="size-4 shrink-0" strokeWidth={1.5} />
                        {meeting.time || <span className="opacity-35">—</span>}
                        {(() => {
                          const config = statusConfig[meeting.status];
                          return <Badge variant={config.variant}>{config.label}</Badge>;
                        })()}
                      </span>
                      <span className={cn("flex min-w-0 items-center gap-1", MEETING_TILE_DETAILS)}>
                        <MapPin className="size-4 shrink-0" strokeWidth={1.5} />
                        {meeting.location ? (
                          <span className="truncate" title={meeting.location}>{meeting.location}</span>
                        ) : (
                          <span className="opacity-35">—</span>
                        )}
                      </span>

                    <div
                      className={cn(
                        "mt-4 grid w-full gap-2 md:hidden",
                        PILL_GRID_COLS[mobilePillCount(meeting, showListPrint)]
                      )}
                    >
                      {canEdit && (
                        <Button
                          variant="tonal"
                          size="tileSm"
                          onClick={(e) => {
                            e.stopPropagation();
                            const href = `${prefix}/meetings/${meeting.id}/edit`;
                            dispatchRouteSkeletonStart(href);
                            router.push(href);
                          }}
                          {...agendaEditWarmupProps(warmEdit, meeting.id)}
                        >
                          <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={mobilePillLabel(meeting, showListPrint)}>Edit</span>
                        </Button>
                      )}
                      <Button asChild variant="soft" size="tileSm">
                        <Link
                          href={`${prefix}/meetings/${meeting.id}`}
                          onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                          onPointerEnter={() => router.prefetch(viewHref)}
                        >
                          <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={mobilePillLabel(meeting, showListPrint)}>View</span>
                        </Link>
                      </Button>
                      {canViewPodcast(meeting) && (
                        <Button
                          variant="soft"
                          size="tileSm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPodcastPlayer({ id: meeting.id, title: meeting.title, date: meeting.date });
                          }}
                        >
                          <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={mobilePillLabel(meeting, showListPrint)}>Podcast Briefing</span>
                        </Button>
                      )}
                      {canCallAbout(meeting) && (
                        <Button
                          variant="soft"
                          size="tileSm"
                          aria-label="Phone Briefing about this meeting"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPhoneBriefingMeetingId(meeting.id);
                          }}
                        >
                          <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={mobilePillLabel(meeting, showListPrint)}>Phone Briefing</span>
                        </Button>
                      )}
                      {showListPrint &&
                        renderPrintMenu(meeting.id, "mobile", {
                          labelClass: mobilePillLabel(meeting, showListPrint),
                        })}
                    </div>
                  </div>

                  {showListDesktopExtras && (
                    <div
                      className="hidden md:flex shrink-0 items-center gap-2"
                      // The card navigates on click, and React bubbles clicks through the
                      // Print menu's portal to it: choosing a print item also opened the
                      // viewer, unmounting the packet dialog. Same guard as the Archive
                      // tile's actions.
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canViewPodcast(meeting) && (
                        <Button
                          variant="soft"
                          size="tile"
                          aria-label="Play Podcast Briefing"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPodcastPlayer({ id: meeting.id, title: meeting.title, date: meeting.date });
                          }}
                        >
                          <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={MEETING_TILE_LABEL}>Podcast Briefing</span>
                        </Button>
                      )}
                      {canCallAbout(meeting) && (
                        <Button
                          variant="soft"
                          size="tile"
                          aria-label="Phone Briefing about this meeting"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPhoneBriefingMeetingId(meeting.id);
                          }}
                        >
                          <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                          <span className={MEETING_TILE_LABEL}>Phone Briefing</span>
                        </Button>
                      )}
                      {showListPrint &&
                        renderPrintMenu(meeting.id, "desktop")}
                    </div>
                  )}
                  </div>{/* end content+actions wrapper */}
              </>
            );

            return (
              <Fragment key={meeting.id}>
              {newMonth && (
                <div className={cn("relative hidden pt-1 md:block", SECTION_LABEL, "tracking-[.12em]")}>
                  <span
                    aria-hidden
                    className="absolute -left-[33px] top-[7px] size-2.5 rounded-full border-2 border-border bg-background"
                  />
                  {timelineMonthLabel(meeting.date)}
                </div>
              )}
              <div className="relative" {...(idx === 0 ? { "data-tour": "meeting-card" } : {})}>
                <span
                  aria-hidden
                  className={cn(
                    "absolute -left-[35px] top-1/2 hidden size-3.5 -translate-y-1/2 rounded-full border-[3px] bg-background md:block",
                    late ? "border-warning" : "border-primary-600/50",
                  )}
                />
                {late && (
                  <span className="absolute -top-2.5 left-[124px] z-20 hidden rounded-full bg-warning-bg px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[.06em] text-warning md:inline">
                    Past · not yet published
                  </span>
                )}
                <Card {...cardProps}>
                  {mobileDateHeader}
                  <div className="flex items-stretch">
                    {desktopDateBlock}
                    {desktopActions}
                    {tileBody}
                  </div>{/* end flex items-stretch */}
                </Card>
                {embargo && <PublicEmbargoBar countdown={embargo} radius="rounded-b-lg" />}
              </div>
              </Fragment>
            );
          })}
        </div>
          {activeMeetings.length === 0 && !showUpcomingBanner && (
            <EmptyState message="No upcoming meetings yet. As soon as your district publishes one, it'll show up here." />
          )}
        </TabsContent>

        <TabsContent value="archive">
          {pastArchived.length > 0 ? (
            <div className="space-y-3">
              {pastArchived.map((m) => (
                <ArchiveMeetingTile
                  key={m.id}
                  meeting={m}
                  role={role}
                  prefix={prefix}
                  isProEnabled={isProEnabled}
                  isPublicView={isPublicView}
                  callPhone={callPhone}
                />
              ))}
            </div>
          ) : (
            <EmptyState message="No past published meetings in the last 60 days." />
          )}
        </TabsContent>
      </Tabs>

      {/* New Meeting Modal */}
      <Dialog open={showNewMeeting} onOpenChange={setShowNewMeeting}>
        <DialogContent
          showCloseButton
          className="grid max-w-[calc(100%-2rem)] gap-4 rounded-lg p-6 sm:max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>New Meeting</DialogTitle>
            <DialogDescription>
              Create a new meeting using your organization template or by copying a past meeting.
            </DialogDescription>
          </DialogHeader>

          {loadingNewMeeting && (
            <p className="-mt-2 flex items-center gap-1.5 text-xs text-text-muted">
              <Loader2 className="size-3 animate-spin" strokeWidth={2.5} />
              Loading meeting defaults…
            </p>
          )}

          {/* No Meeting Type field for now: every new meeting is REGULAR (the
              default in `newMeeting`), which also picks the auto template. */}
          <div className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="mb-0.5 text-sm font-medium text-text-muted">
                      {sourceValue && !sourceValue.startsWith("t:") ? "Copying from" : "Template"}
                    </p>
                    <p className="truncate text-base font-medium text-text">
                      {sourceLabel}
                    </p>
                    {sourceValue && !sourceValue.startsWith("t:") && (
                      <p className="mt-1 text-xs text-text-muted">
                        Sections and items will be copied. File attachments are not copied — each item&apos;s description will list the prior attachment filenames instead.
                      </p>
                    )}
                  </div>
                  {(templates.length > 0 || cloneSources.length > 0) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setShowSourcePicker(true)}
                    >
                      Choose template
                    </Button>
                  )}
                </div>
                <div>
                  <Label>Title</Label>
                  <Input
                    type="text"
                    value={newMeeting.title}
                    onChange={(e) => setNewMeeting({ ...newMeeting, title: e.target.value })}
                    placeholder="e.g., Regular Board Meeting"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label>Date</Label>
                    <Input
                      type="date"
                      value={newMeeting.date}
                      onChange={(e) => setNewMeeting({ ...newMeeting, date: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label>Time</Label>
                    <Input
                      type="time"
                      value={timeTo24h(newMeeting.time)}
                      onChange={(e) => setNewMeeting({ ...newMeeting, time: timeTo12h(e.target.value) })}
                    />
                  </div>
                </div>
                <div>
                  <Label>Location</Label>
                  <Input
                    type="text"
                    value={newMeeting.location}
                    onChange={(e) => setNewMeeting({ ...newMeeting, location: e.target.value })}
                    placeholder="e.g., District Board Room"
                  />
                </div>
              </div>

          {createError && (
            <div className="text-sm text-danger">
              <p>{createError}</p>
              {createUpgradeUrl && (
                <Link
                  href={createUpgradeUrl}
                  className="mt-1 inline-block font-medium underline"
                  onClick={() => setShowNewMeeting(false)}
                >
                  See plans
                </Link>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewMeeting(false)}>
              Cancel
            </Button>
            <Button loading={creating}
              onClick={createMeeting}
              disabled={!newMeeting.title || !newMeeting.date || !newMeeting.time || !newMeeting.location}
            >
              {creating ? "Creating..." : "Create Meeting"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Source Picker Modal */}
      <Dialog open={showSourcePicker} onOpenChange={setShowSourcePicker}>
        <DialogContent
          showCloseButton
          className="grid max-w-[calc(100%-2rem)] gap-4 rounded-lg p-6 sm:max-w-3xl"
        >
          <DialogHeader>
            <DialogTitle>Choose a starting point</DialogTitle>
          </DialogHeader>

          <div className="grid max-h-[60vh] grid-cols-2 gap-4">
            {/* Templates column */}
            <div className="flex flex-col gap-2 overflow-y-auto">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.06em] text-text-muted">
                    Templates
                  </p>
                  {/* The template the server would pick unprompted. Named, not
                      described by meeting type: the dialog no longer asks for one. */}
                  <SelectableCard
                    selected={sourceValue === ""}
                    onClick={() => { setSourceValue(""); setShowSourcePicker(false); }}
                    title={autoTemplateLabel}
                    subtitle="Chosen automatically"
                  />
                  {templates.map((tpl) => (
                    <SelectableCard
                      key={tpl.id}
                      selected={sourceValue === `t:${tpl.id}`}
                      onClick={() => { setSourceValue(`t:${tpl.id}`); setShowSourcePicker(false); }}
                      title={tpl.name}
                      subtitle={tpl.isDefault ? "Default template" : undefined}
                    />
                  ))}
                  {templates.length === 0 && (
                    <p className="text-sm text-text-muted">No templates configured.</p>
                  )}
                </div>

                {/* Past meetings column */}
                <div className="flex flex-col gap-2 overflow-y-auto">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-[0.06em] text-text-muted">
                    Past Meetings
                  </p>
                  {pastYearMeetings.length === 0 ? (
                    <p className="text-sm text-text-muted">No meetings in the past year.</p>
                  ) : (
                    pastYearMeetings.map((src) => (
                      <SelectableCard
                        key={src.id}
                        selected={sourceValue === src.id}
                        onClick={() => { setSourceValue(src.id); setShowSourcePicker(false); }}
                        title={src.title}
                        subtitle={`${src.date}${src.status === "DRAFT" ? " · Draft" : ""}`}
                      />
                    ))
                  )}
                </div>
              </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSourcePicker(false)}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <GuidedTour
        tourId="dashboard"
        steps={DASHBOARD_TOUR_STEPS}
        eventName="start-tour"
        onStepChange={openSettingsReviewOnTourEnd}
      />
      {packetOptions && (
        <BoardPacketOptionsModal
          meetingId={packetOptions.id}
          prefix={prefix}
          mode={packetOptions.mode}
          onClose={() => setPacketOptions(null)}
          onDownload={downloadPdf}
          prefetchedData={getPrefetchedPacketOptions(packetOptions.id)}
        />
      )}
      {podcastPlayer && (
        <PodcastPlayerModal
          open
          onOpenChange={(o) => {
            if (!o) setPodcastPlayer(null);
          }}
          src={`${prefix}/api/meetings/${podcastPlayer.id}/podcast-audio`}
          title={podcastPlayer.title}
          subtitle={formatPodcastDate(podcastPlayer.date)}
        />
      )}
      {phoneBriefingMeetingId && (
        <PhoneBriefingDialog
          prefix={prefix}
          meetingId={phoneBriefingMeetingId}
          initialPhone={callPhone}
          onClose={() => setPhoneBriefingMeetingId(null)}
        />
      )}
    </ContentReveal>
  );
}
