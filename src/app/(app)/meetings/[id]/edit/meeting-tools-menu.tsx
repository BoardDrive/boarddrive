"use client";

import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import {
  Columns2PlusLeft,
  Mail,
  Mic,
  Newspaper,
  Phone,
  ScrollText,
  Summary,
  Trash2,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import { ToolsGearIcon } from "@/components/icons/tools-gear-icon";
import { NumberedDocIcon } from "@/components/icons/numbered-doc-icon";
import { MotionTrackingDocIcon } from "@/components/icons/motion-tracking-doc-icon";

import { createApi } from "@/lib/api-client";
import { DEMO_SLUG } from "@/lib/demo/constants";
import { Meeting } from "@/lib/types";
import {
  buttonVariants,
  MEETING_TILE_ICON,
  MEETING_TILE_ICON_STROKE,
  MEETING_TILE_LABEL,
} from "@/components/ui/button";
import { ResponsiveMenu } from "@/components/responsive-menu";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { nameInitials } from "@/lib/recent-activity";
import { cn } from "@/lib/utils";
import { saveFailureMessage } from "@/lib/save-failure";
import { useRole } from "@/lib/role-context";
import { useDownload } from "@/lib/use-download";
import { formatMinutesStamp, type MinutesStatus } from "@/lib/minutes-status";
import type { BoardVisitSummary } from "@/lib/board-visits";
import { localToday, minutesNextStep, type MinutesStepId } from "@/lib/minutes-next-step";
import {
  describePodcastStatus,
  describeSummaryStatus,
  type AiToolsStatus,
} from "@/lib/ai-tools-status";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProBadge } from "@/components/pro-badge";
import type { MeetingToolFlags, StatusOption, ToolId } from "./meeting-menu-types";
import { MENU_COLUMN_LABEL_CLASS } from "./meeting-menu-types";
import NotifyBoardDialog from "./notify-board-dialog";
import NotifyPublicDialog from "./notify-public-dialog";

/** Which column a tool sits in. Order here is the order they render. */
type ToolGroup = "board" | "minutes";

interface ToolAction {
  id: ToolId;
  group: ToolGroup;
  /** Small glyph for the row. */
  icon?: LucideIcon | typeof MotionTrackingDocIcon;
  /** Step number drawn inside a document icon big enough to span both lines. */
  step?: number;
  title: string;
  /** Standing explanation of what the tool does. */
  description: string;
  /** Live status, when there is one — replaces `description` on the row. */
  status?: string | null;
  locked: boolean;
  /** Present but nothing to open yet: no Pro badge, no hover. */
  disabled?: boolean;
  /** Control at the row's right edge — a switch or a count. Sits outside the row's button. */
  trailing?: ReactNode;
  /** Its own row under this one (the sign-in avatars), outside the row's button. */
  after?: ReactNode;
  /** `next`: where the user most likely goes now. `muted`: past its moment, still clickable. */
  emphasis?: "next" | "muted";
  onClick: () => void;
  dataTour?: string;
  /** Rule above this row, marking off the end of the minutes cycle. */
  separatorBefore?: boolean;
}

type VisibilityField =
  | "aiSummaryVisibleToBoard"
  | "podcastAudioVisibleToBoard"
  | "phoneBriefingVisibleToBoard";

/** A line under a board-visibility row: why a switch didn't (or can't) flip. */
function VisibilityNote({ tone, message }: { tone: "error" | "hint"; message: string }) {
  return (
    <p
      role="alert"
      className="mx-2 mb-1 rounded-md px-2 py-1 text-xs leading-snug"
      style={
        tone === "error"
          ? { background: "var(--danger-bg)", color: "var(--danger)" }
          : { background: "var(--warning-bg)", color: "var(--warning)" }
      }
    >
      {message}
    </p>
  );
}

const GROUP_LABELS: Record<ToolGroup, string> = {
  board: "Board Tools",
  minutes: "Minutes Tools",
};

/**
 * A section of the mobile drawer. The two tool columns plus the delete /
 * status footer, which is one destination on a phone even though desktop
 * splits it into two cells under their columns.
 */
type TabKey = ToolGroup | "access";

const TAB_LABELS: Record<TabKey, string> = {
  board: "Board",
  minutes: "Minutes",
  access: "Meeting",
};

/**
 * One tool row: icon, title, and a second line carrying live status when the
 * tool has any and its standing description otherwise. The second line is
 * always rendered, so the panel doesn't reflow as minutes status loads in.
 */
function ToolRow({
  action,
  onRun,
}: {
  action: ToolAction;
  onRun: (action: ToolAction) => void;
}) {
  const { icon: Icon, step, title, description, status, locked, disabled, trailing, emphasis, dataTour } = action;
  const content = (
    <>
      {/* 28px: the painted glyph sits inside the title-to-description band
          rather than overshooting the text beside it. */}
      <span className="mt-1 flex size-7 shrink-0 items-center justify-center text-muted-foreground transition-colors group-hover:text-foreground">
        {step !== undefined ? (
          <NumberedDocIcon step={step} className="h-7 w-auto" strokeWidth={1.5} />
        ) : Icon ? (
          <Icon className="size-7" strokeWidth={1.5} />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium leading-tight text-foreground">
          {title}
          {locked && <ProBadge />}
        </span>
        <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
          {status ?? description}
        </span>
      </span>
    </>
  );

  const emphasisClass =
    emphasis === "next"
      ? "bg-black/[0.04]"
      : emphasis === "muted"
        ? "opacity-60 enabled:hover:opacity-100"
        : "";

  if (!trailing) {
    return (
      <button
        type="button"
        data-tour={dataTour}
        onClick={() => onRun(action)}
        disabled={locked || disabled}
        className={cn(
          "group flex w-full items-start gap-3 rounded-lg px-2 py-2.5 text-left transition-colors enabled:hover:bg-primary-100 enabled:hover:text-primary-900 disabled:cursor-not-allowed disabled:opacity-60 md:p-2",
          emphasisClass
        )}
      >
        {content}
      </button>
    );
  }

  // A control inside a <button> is invalid, so the row's own button and the
  // control are siblings under one tinted wrapper.
  return (
    <div
      data-tour={dataTour}
      className={cn(
        "group flex w-full items-start gap-3 rounded-lg px-2 py-2.5 transition-colors md:p-2",
        emphasisClass,
        locked && "cursor-not-allowed opacity-60",
        !locked && !disabled && "hover:bg-primary-100 hover:text-primary-900"
      )}
    >
      <button
        type="button"
        onClick={() => onRun(action)}
        disabled={locked || disabled}
        className="flex min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-default"
      >
        {content}
      </button>
      <div className="mt-0.5 shrink-0">{trailing}</div>
    </div>
  );
}

const MAX_SIGNIN_AVATARS = 6;

/**
 * The board members who have been in since publication, as a row of their own
 * under Board sign-ins. Opens the same roster. Faces start in the icon column.
 */
function SignInAvatarsRow({
  members,
  onOpen,
}: {
  members: BoardVisitSummary["members"];
  onOpen: () => void;
}) {
  const shown = members.slice(0, MAX_SIGNIN_AVATARS);
  const more = members.length - shown.length;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Show board sign-ins: ${members.length} signed in since publication`}
      className="flex w-full items-center rounded-lg pb-2.5 pl-[3rem] pr-2 pt-2 text-left transition-colors hover:bg-primary-100 md:pb-2"
    >
      {shown.map((m) => {
        const name = m.name ?? m.email;
        return (
          <Avatar key={m.userId} title={name} className="-ml-1.5 size-7 ring-2 ring-card first:ml-0">
            <AvatarImage src={m.image ?? undefined} alt="" referrerPolicy="no-referrer" />
            <AvatarFallback className="bg-primary-100 text-[10px] font-semibold tracking-tight text-primary-700">
              {nameInitials(name)}
            </AvatarFallback>
          </Avatar>
        );
      })}
      {more > 0 && (
        <span className="-ml-1.5 flex size-7 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground ring-2 ring-card">
          +{more}
        </span>
      )}
    </button>
  );
}

/** When the notes were last touched, from either capture surface. */
function editStatusText(s: MinutesStatus | null): string | null {
  if (!s) return null;
  const stamp = formatMinutesStamp(s.notes.lastUpdatedAt);
  return stamp ? `Last edited ${stamp}` : "Nothing captured yet";
}

function approvedStatusText(s: MinutesStatus | null): string | null {
  if (!s) return null;
  const stamp = formatMinutesStamp(s.approved.uploadedAt);
  return stamp ? `Uploaded ${stamp}` : "Not uploaded yet";
}

/** "Aug 18, 7:42 PM" — the roster is read at a glance, so no year, no seconds. */
function visitStamp(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** `#item-<id>`, or "" when there is no sensible target to land on. */
function itemHash(itemId: string | null | undefined): string {
  return itemId ? `#item-${itemId}` : "";
}

interface MeetingToolsMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meeting: Meeting;
  setMeeting: Dispatch<SetStateAction<Meeting>>;
  statusOptions: StatusOption[];
  flags: MeetingToolFlags;
  isSuperuser: boolean;
  isAdminOrAbove: boolean;
  /** From /edit-data — already on hand when the editor mounts. */
  onUploadMinutes: () => void;
  onDeleteMeeting: () => void;
  triggerClass: string;
  panelClass: string;
  /**
   * Replace the gear "Tools" tile — used by the quick-view hamburger so the
   * popover anchors to that header button instead of the edit-page tile.
   */
  customTrigger?: ReactNode;
  /** Desktop popover alignment — defaults to end (gear tile on the right). */
  menuAlign?: "start" | "center" | "end";
  /** Shift the desktop popover so it can flush with a panel edge. */
  menuAlignOffset?: number;
  /** Keep the desktop popover inside the viewport. */
  menuCollisionPadding?: number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;
}

/**
 * The meeting "Tools" menu. Every action lives in exactly one place — its
 * group column — and stays there whatever else the menu shows.
 */
export default function MeetingToolsMenu({
  open,
  onOpenChange,
  meeting,
  setMeeting,
  statusOptions,
  flags,
  isSuperuser,
  isAdminOrAbove,
  onUploadMinutes,
  onDeleteMeeting,
  triggerClass,
  panelClass,
  customTrigger,
  menuAlign,
  menuAlignOffset,
  menuCollisionPadding,
}: MeetingToolsMenuProps) {
  const router = useRouter();
  const { isProEnabled, tenantSlug } = useRole();
  const isDemo = tenantSlug === DEMO_SLUG;
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const api = createApi(tenantSlug);
  const { download: downloadPdf } = useDownload();
  const { aiItemSummaryEnabled, aiPodcastEnabled, aiPhoneBriefingEnabled, showMotionTracking } = flags;

  // Fetched here rather than seeded from /edit-data, and warmed once the page
  // is idle so the first Tools open still has its subtitles.
  //
  // The seed cost six queries on the editor's single blocking request — for a
  // menu that is closed on arrival and re-fetches this anyway on every open.
  // Warming it from here keeps the same first-open experience while leaving
  // the request the first paint waits on carrying only what it paints.
  //
  // `open` stays in the deps: an upload or edit on this page still has to show
  // up, and previous text stays visible during that refresh.
  const [minutesStatus, setMinutesStatus] = useState<MinutesStatus | null>(null);
  // The status route has no plan gate, and step 3 is gated on it.
  const canSeeMinutesStatus = isSuperuser;
  const canSeeAiStatus = isSuperuser && isProEnabled;
  const [warmed, setWarmed] = useState(false);

  useEffect(() => {
    if (!canSeeMinutesStatus || warmed) return;
    const mark = () => setWarmed(true);
    const idle = window.requestIdleCallback?.(mark);
    const timer = idle === undefined ? window.setTimeout(mark, 1500) : null;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [canSeeMinutesStatus, warmed]);

  useEffect(() => {
    if (!canSeeMinutesStatus) return;
    if (!open && !warmed) return;
    const controller = new AbortController();
    fetch(`${prefix}/api/meetings/${meeting.id}/minutes-status`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (body?.status) setMinutesStatus(body.status as MinutesStatus);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, warmed, canSeeMinutesStatus, prefix, meeting.id]);

  // Board sign-ins since publication. Fetched on open rather than seeded from
  // /edit-data: it changes on its own between opens, without anything on this
  // page having happened.
  const [boardVisits, setBoardVisits] = useState<BoardVisitSummary | null>(null);
  // From midnight after the meeting day, Notify Board and Board sign-ins are
  // greyed out rather than removed, so the menu keeps its shape. The email
  // describes a meeting still to come, and the sign-in count would keep
  // taking in later visits — `lastSeenAt` holds only the latest one, so the
  // pre-meeting window cannot be reconstructed honestly either.
  const meetingHeld = meeting.date < localToday();
  const [showRoster, setShowRoster] = useState(false);
  const [pressedStatus, setPressedStatus] = useState<StatusOption["key"] | null>(null);

  // Committee meetings don't draw from the board roster and never take a
  // roll-call vote, so the Motion Tracking download asks once, defaulting to
  // the nameless/blank-row variant for them. New meetings are all REGULAR (the
  // create dialog no longer asks for a type), so the Committee meeting switch
  // in Meeting Details is what marks one now; the types still count for older
  // meetings.
  const isCommitteeMeeting =
    meeting.motionsInNotes === true ||
    meeting.type === "COMMITTEE" ||
    meeting.type === "COMMITTEE_OF_THE_WHOLE";
  const [showMotionOptions, setShowMotionOptions] = useState(false);
  const [showNotifyBoard, setShowNotifyBoard] = useState(false);
  const [showNotifyPublic, setShowNotifyPublic] = useState(false);
  const [motionIncludeNames, setMotionIncludeNames] = useState(!isCommitteeMeeting);

  useEffect(() => {
    if (!open || !isSuperuser || meetingHeld) return;
    const controller = new AbortController();
    fetch(`${prefix}/api/meetings/${meeting.id}/board-visits`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (body?.visits) setBoardVisits(body.visits as BoardVisitSummary);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, isSuperuser, meetingHeld, prefix, meeting.id]);

  // Where the AI tools stand. One fetch for all of them, so
  // opening the menu does not cost a round trip per row.
  const [aiStatus, setAiStatus] = useState<AiToolsStatus | null>(null);

  useEffect(() => {
    if (!open || !isSuperuser) return;
    const controller = new AbortController();
    fetch(`${prefix}/api/meetings/${meeting.id}/ai-status`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (body?.status) setAiStatus(body.status as AiToolsStatus);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, isSuperuser, prefix, meeting.id]);

  // Board-visibility switches are optimistic. `visibilitySaving` dims and
  // disables the one in flight, and toggleVisibility refuses it while it is
  // there (a discrete click re-renders before the next one is handled).
  const [visibilitySaving, setVisibilitySaving] = useState<ReadonlySet<VisibilityField>>(new Set());
  const [visibilityNote, setVisibilityNote] = useState<{
    field: VisibilityField;
    tone: "error" | "hint";
    message: string;
  } | null>(null);

  // Which section the mobile drawer is showing. Null means the first tab.
  // Cleared on close so the next open re-derives it.
  const [mobileTab, setMobileTab] = useState<TabKey | null>(null);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setMobileTab(null);
      setPressedStatus(null);
      setVisibilityNote(null);
    }
    onOpenChange(next);
  };

  const close = () => onOpenChange(false);

  /** Navigates to a route, closing the menu first. */
  const go = (path: string) => {
    close();
    router.push(`${prefix}${path}`);
  };

  /** Navigates to a Pro-gated route, closing the menu first. */
  const goPro = (path: string) => {
    if (!isProEnabled) return;
    go(path);
  };

  /** Optimistic board-visibility toggle, rolled back if the PATCH fails. */
  const toggleVisibility = async (field: VisibilityField, next: boolean) => {
    if (visibilitySaving.has(field)) return;
    setVisibilitySaving((prev) => new Set(prev).add(field));
    setVisibilityNote(null);
    setMeeting({ ...meeting, [field]: next });
    try {
      await api.meetings.update(meeting.id, { [field]: next });
    } catch (err) {
      setMeeting((m) => ({ ...m, [field]: !next }));
      setVisibilityNote({
        field,
        tone: "error",
        message: `Couldn't change this, so it was put back. ${saveFailureMessage(err)}`,
      });
    } finally {
      setVisibilitySaving((prev) => {
        const next = new Set(prev);
        next.delete(field);
        return next;
      });
    }
  };

  const visibilityNoteFor = (field: VisibilityField) =>
    visibilityNote?.field === field ? (
      <VisibilityNote tone={visibilityNote.tone} message={visibilityNote.message} />
    ) : undefined;

  const switchStyle = (on: boolean, enabled = true) => ({
    background: on ? "#16a34a" : "var(--border)",
    width: "2.25rem",
    height: "1.25rem",
    padding: "0 0.15rem",
    ...(enabled ? {} : { opacity: 0.5, cursor: "not-allowed" as const }),
  });

  const knobStyle = (on: boolean) => ({
    width: "0.9rem",
    height: "0.9rem",
    left: on ? "calc(100% - 1.05rem)" : "0.15rem",
  });

  const hasPodcastAudio = Boolean(meeting.podcastAudioDriveId);
  const podcastOn = meeting.podcastAudioVisibleToBoard ?? false;
  const summaryOn = meeting.aiSummaryVisibleToBoard ?? false;
  const reviewCallOn = meeting.phoneBriefingVisibleToBoard !== false;

  const podcastSwitch = (
    <button
      type="button"
      role="switch"
      aria-checked={podcastOn}
      aria-disabled={!hasPodcastAudio}
      aria-label="Toggle podcast audio visibility for board members"
      aria-busy={visibilitySaving.has("podcastAudioVisibleToBoard")}
      disabled={visibilitySaving.has("podcastAudioVisibleToBoard")}
      onClick={() => {
        if (!hasPodcastAudio) {
          // The tooltip only shows on hover; say it where touch can read it too.
          setVisibilityNote({
            field: "podcastAudioVisibleToBoard",
            tone: "hint",
            message: "Generate the podcast audio first to enable this.",
          });
          return;
        }
        void toggleVisibility("podcastAudioVisibleToBoard", !podcastOn);
      }}
      className="relative shrink-0 flex items-center rounded-full transition-colors"
      style={switchStyle(
        podcastOn,
        hasPodcastAudio && !visibilitySaving.has("podcastAudioVisibleToBoard")
      )}
    >
      <span
        className="absolute rounded-full bg-white shadow transition-all"
        style={knobStyle(podcastOn)}
      />
    </button>
  );

  const reviewCallSwitch = (
    <button
      type="button"
      role="switch"
      aria-checked={reviewCallOn}
      aria-label="Toggle the AI agent review call for board members"
      aria-busy={visibilitySaving.has("phoneBriefingVisibleToBoard")}
      disabled={visibilitySaving.has("phoneBriefingVisibleToBoard")}
      onClick={() => void toggleVisibility("phoneBriefingVisibleToBoard", !reviewCallOn)}
      className="relative flex shrink-0 items-center rounded-full transition-colors"
      style={switchStyle(reviewCallOn, !visibilitySaving.has("phoneBriefingVisibleToBoard"))}
    >
      <span
        className="absolute rounded-full bg-white shadow transition-all"
        style={knobStyle(reviewCallOn)}
      />
    </button>
  );

  const summarySwitch = (
    <button
      type="button"
      role="switch"
      aria-checked={summaryOn}
      aria-label="Toggle AI summary visibility for board members"
      aria-busy={visibilitySaving.has("aiSummaryVisibleToBoard")}
      disabled={visibilitySaving.has("aiSummaryVisibleToBoard")}
      onClick={() => void toggleVisibility("aiSummaryVisibleToBoard", !summaryOn)}
      className="relative flex shrink-0 items-center rounded-full transition-colors"
      style={switchStyle(summaryOn, !visibilitySaving.has("aiSummaryVisibleToBoard"))}
    >
      <span
        className="absolute rounded-full bg-white shadow transition-all"
        style={knobStyle(summaryOn)}
      />
    </button>
  );

  // Sign-ins, not reads — see the roster dialog for the wording that keeps
  // this from being mistaken for a read receipt. The row holds its place
  // whatever the answer, so the panel never reflows.
  const signInsPublished = meeting.status === "PUBLISHED";
  const signInsUntracked = Boolean(boardVisits) && !boardVisits?.publishedAt;
  const signInsTrailing = !signInsPublished ? (
    <span className="text-xs text-muted-foreground">Not published</span>
  ) : signInsUntracked ? (
    // Published before sign-ins were tracked, so there is no window to
    // measure. "0 of 7" would read as "nobody looked", the one thing this
    // number must never say when it simply does not know.
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-default text-xs text-muted-foreground">Not tracked</span>
      </TooltipTrigger>
      <TooltipContent>
        Published before sign-in tracking began, so there is no window to count from
      </TooltipContent>
    </Tooltip>
  ) : (
    <span className="rounded-full bg-primary-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-primary-800">
      {boardVisits ? `${boardVisits.visited} of ${boardVisits.total}` : "—"}
    </span>
  );

  // Pointing at the next minutes step. Needs the status to have landed, so
  // nothing is highlighted (or greyed) on a guess.
  const guide = minutesStatus
    ? minutesNextStep({
        meetingDate: meeting.date,
        today: localToday(),
        finished: Boolean(minutesStatus.finish.doneAt),
        approvedUploaded: Boolean(minutesStatus.approved.uploadedAt),
      })
    : null;
  const guideProps = (id: MinutesStepId) => ({
    emphasis: guide?.next === id ? ("next" as const) : guide?.muted.includes(id) ? ("muted" as const) : undefined,
  });

  const notifyBoardShown =
    isSuperuser && (meeting.status === "REVIEW" || meeting.status === "PUBLISHED");
  const signedInMembers =
    signInsPublished && !signInsUntracked && boardVisits
      ? boardVisits.members.filter((m) => m.sincePublished)
      : [];

  // Every tool the menu can show, in render order, already filtered by role
  // and tenant tool flags. This list IS the menu.
  const actions: ToolAction[] = [];

  if (isAdminOrAbove && aiItemSummaryEnabled) {
    actions.push({
      id: "summary-maker",
      group: "board",
      icon: Summary,
      title: "AI Summary Maker",
      dataTour: "edit-tools-summary-maker",
      description: "Plain-language item summaries",
      status: canSeeAiStatus ? describeSummaryStatus(aiStatus?.summaries ?? null) : null,
      locked: !isProEnabled,
      trailing: summarySwitch,
      after: visibilityNoteFor("aiSummaryVisibleToBoard"),
      onClick: () => goPro(`/meetings/${meeting.id}/summary-maker`),
    });
  }

  if (isAdminOrAbove && aiPodcastEnabled) {
    actions.push({
      id: "podcast-maker",
      group: "board",
      icon: Mic,
      title: "Podcast Briefing",
      dataTour: "edit-tools-podcast-maker",
      description: "Audio recap of the agenda",
      status: canSeeAiStatus ? describePodcastStatus(aiStatus?.podcast ?? null) : null,
      locked: !isProEnabled,
      trailing: hasPodcastAudio ? (
        podcastSwitch
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{podcastSwitch}</TooltipTrigger>
          <TooltipContent>Generate the podcast audio first to enable this</TooltipContent>
        </Tooltip>
      ),
      after: visibilityNoteFor("podcastAudioVisibleToBoard"),
      onClick: () => goPro(`/meetings/${meeting.id}/podcast`),
    });
  }

  if (isAdminOrAbove && aiPhoneBriefingEnabled) {
    actions.push({
      id: "review-call",
      group: "board",
      icon: Phone,
      title: "Phone Briefing",
      description: reviewCallOn
        ? "Board members can ask for a call"
        : "Off: board members can't ask for a call",
      locked: !isProEnabled,
      trailing: reviewCallSwitch,
      after: visibilityNoteFor("phoneBriefingVisibleToBoard"),
      onClick: () => void toggleVisibility("phoneBriefingVisibleToBoard", !reviewCallOn),
    });
  }

  // Only once board members can open the agenda: REVIEW (the ones the review
  // preview setting admits) or PUBLISHED. The email says which. Opens a
  // dialog, so the menu closes first (see the roster below).
  if (notifyBoardShown) {
    actions.push({
      id: "notify-board",
      group: "board",
      dataTour: "edit-tools-notify-board",
      icon: Mail,
      title: "Notify Board",
      description: meetingHeld
        ? "Meeting held"
        : meeting.status === "REVIEW"
          ? "Email board: ready for review"
          : "Email board: agenda published",
      locked: false,
      disabled: meetingHeld,
      separatorBefore: true,
      onClick: () => {
        close();
        setShowNotifyBoard(true);
      },
    });
  }

  // The press list is told when the PUBLISHED agenda opens to the public. A
  // draft or review agenda is not public, so there is nothing to link to.
  if (isSuperuser && meeting.status === "PUBLISHED") {
    actions.push({
      id: "notify-public",
      group: "board",
      icon: Newspaper,
      title: "Notify Public",
      description: meetingHeld ? "Meeting held" : "Email the press list: when the agenda opens",
      locked: false,
      disabled: meetingHeld,
      onClick: () => {
        close();
        setShowNotifyPublic(true);
      },
    });
  }

  if (isSuperuser) {
    actions.push({
      id: "board-signins",
      group: "board",
      icon: Users,
      title: "Board sign-ins",
      description: meetingHeld ? "Meeting held" : "Board members signed in since publishing",
      locked: false,
      // The rule goes above whichever of these two comes first.
      separatorBefore: !notifyBoardShown,
      disabled: meetingHeld || !signInsPublished || signInsUntracked || !boardVisits,
      trailing: meetingHeld ? undefined : signInsTrailing,
      after:
        !meetingHeld && signedInMembers.length > 0 ? (
          <SignInAvatarsRow
            members={signedInMembers}
            onOpen={() => {
              close();
              setShowRoster(true);
            }}
          />
        ) : undefined,
      onClick: () => {
        close();
        setShowRoster(true);
      },
    });
  }

  if (isSuperuser) {
    actions.push({
      id: "capture",
      group: "minutes",
      // The first of the two minutes links — the one you open while the board
      // is in session (Minutes Mode: the agenda with a notes column beside it).
      icon: Columns2PlusLeft,
      title: "Capture minutes during meeting",
      description: "Minutes Mode in the agenda view",
      // DEFAULT-floor capability (see features.ts) — not an AI upsell.
      locked: false,
      dataTour: "edit-tools-create-minutes",
      ...guideProps("capture"),
      // Once step 3 is done the notes are the finalized record, not live.
      disabled: Boolean(minutesStatus?.finish.doneAt),
      // Resume where the notes stop: the agenda viewer already resolves
      // `#item-<id>` to its section and scrolls to it, so reopening mid-meeting
      // lands on the first item still blank rather than back at the top.
      onClick: () =>
        go(
          `/meetings/${meeting.id}?minutes=1${itemHash(minutesStatus?.notes.resumeItemId)}`
        ),
    });
  }

  // The second minutes link. It used to be steps 2 and 3 ("Draft minutes" and
  // "Export minutes"), but both opened the same page — the export button lives
  // on the draft — so they are one row: the draft until it is exported, and
  // the finished record after.
  if (isSuperuser) {
    const finishedAt = minutesStatus?.finish.doneAt ?? null;
    const inApp = minutesStatus?.finish.mode === "app";
    const doneStamp = formatMinutesStamp(finishedAt);
    // "Export" was where the pointer sat once the draft was finished; it is
    // this row now. Greyed only when the whole cycle is behind you.
    const draftEmphasis =
      guide?.next === "edit-minutes" || guide?.next === "finalize-minutes"
        ? ("next" as const)
        : guide?.muted.includes("finalize-minutes")
          ? ("muted" as const)
          : undefined;
    actions.push({
      id: "edit-minutes",
      group: "minutes",
      icon: ScrollText,
      // Named for WHEN it is used. The minutes group has a row for during the
      // meeting (capture) and this one for afterwards, and "Draft Minutes"
      // alone did not say which.
      title: "Draft minutes after meeting",
      dataTour: "edit-tools-draft-minutes",
      description: "Correct, finish and export the notes",
      status: canSeeMinutesStatus
        ? doneStamp
          ? inApp
            ? `Editing since ${doneStamp}`
            : `Exported to Google Docs ${doneStamp}`
          : editStatusText(minutesStatus)
        : null,
      emphasis: draftEmphasis,
      // DEFAULT-floor — editing notes by hand is not Pro-gated.
      locked: false,
      // Separate target from the row above: the editor hides private sections
      // and items, so the first blank item overall may not be one it can
      // scroll to. Once exported, the page opens on the finished record.
      onClick: () =>
        go(
          finishedAt
            ? `/meetings/${meeting.id}/minutes-review`
            : `/meetings/${meeting.id}/minutes-review${itemHash(
                minutesStatus?.notes.resumeEditItemId
              )}`
        ),
    });
  }

  // "Draft Minutes (doc)" used to sit here. The same download is still one
  // click away inside Draft Minutes, on the Print button in both the List and
  // Cards editors — and those hide it once the minutes have been exported to
  // Google Docs, which this row did not. Offering a Word copy of a draft that
  // had stopped being the record was the whole reason to take it out of a menu
  // that cannot see the export.

  if (showMotionTracking) {
    actions.push({
      id: "motion-pdf",
      group: "minutes",
      icon: MotionTrackingDocIcon,
      title: "Motion Tracking (pdf)",
      description: "Paper and pencil vote tallies",
      locked: false,
      dataTour: "edit-tools-motion-tracking",
      separatorBefore: true,
      onClick: () => {
        close();
        setMotionIncludeNames(!isCommitteeMeeting);
        setShowMotionOptions(true);
      },
    });
  }

  // Last: everything above is working material, this files the record the
  // board actually approved.
  if (isSuperuser) {
    actions.push({
      id: "upload-minutes",
      group: "minutes",
      icon: Upload,
      title: "Upload final minutes",
      description: "File the board-approved copy",
      status: canSeeMinutesStatus ? approvedStatusText(minutesStatus) : null,
      locked: false,
      dataTour: "edit-tools-upload-minutes",
      // Motion Tracking carries the rule when it is on.
      separatorBefore: !showMotionTracking,
      // The same dialog on both minutes paths: it offers "Use the Google Doc"
      // itself when the minutes were exported, and replaces any approved copy
      // already on file.
      onClick: () => {
        close();
        onUploadMinutes();
      },
    });
  }

  const menuActions: ToolAction[] = isDemo
    ? actions.map((a) => ({
        ...a,
        disabled: true,
        trailing: undefined,
        after: undefined,
        onClick: () => {},
      }))
    : actions;

  const groups = (["board", "minutes"] as const).filter((g) =>
    menuActions.some((a) => a.group === g)
  );

  // Mobile only. Desktop lays every section out at once, so it neither renders
  // the tab bar nor consults activeTab — the `hidden md:…` pairs below are what
  // keep one state serving both surfaces.
  const tabs: TabKey[] = [...groups, "access"];
  const activeTab: TabKey =
    mobileTab && tabs.includes(mobileTab) ? mobileTab : tabs[0];

  const runAction = (action: ToolAction) => {
    if (isDemo || action.locked || action.disabled) return;
    action.onClick();
  };

  return (
    <>
      <ResponsiveMenu
        open={open}
        onOpenChange={handleOpenChange}
        title="Meeting tools"
        panelClassName={cn(panelClass, "overflow-hidden")}
        align={menuAlign}
        alignOffset={menuAlignOffset}
        collisionPadding={menuCollisionPadding}
        trigger={
          customTrigger ?? (
            <button
              type="button"
              aria-label="Meeting tools"
              data-tour="edit-tools"
              className={cn(buttonVariants({ variant: "soft" }), triggerClass)}
            >
              <ToolsGearIcon className={cn("hidden md:block", MEETING_TILE_ICON)} strokeWidth={MEETING_TILE_ICON_STROKE} />
              <span className={cn("hidden md:block", MEETING_TILE_LABEL)}>
                Tools
              </span>
              <ToolsGearIcon className="md:hidden size-4 shrink-0" strokeWidth={1.75} />
              <span className="md:hidden">Tools</span>
            </button>
          )
        }
      >
        {/* Section switch — the drawer shows one section at a time, so a
            district with every tool enabled never scrolls past the tools it
            isn't reaching for. Desktop shows all of them side by side and
            hides this. */}
        <div className="px-3 pt-3 md:hidden">
          <div
            className="grid rounded-full p-1"
            style={{
              background: "var(--border)",
              gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))`,
            }}
          >
            {tabs.map((tab) => {
              const isActive = tab === activeTab;
              return (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setMobileTab(tab)}
                  className="min-w-0 truncate rounded-full px-2 py-2.5 text-center text-[0.8125rem] font-semibold transition-colors"
                  style={{
                    background: isActive ? "var(--card)" : "transparent",
                    color: isActive ? "var(--text)" : "var(--text-muted)",
                    boxShadow: isActive ? "0 1px 2px rgba(0,0,0,0.08)" : undefined,
                  }}
                >
                  {TAB_LABELS[tab]}
                </button>
              );
            })}
          </div>
        </div>

        {/* Every tool, always in its own column */}
        <div
          className={cn(
            "flex flex-col gap-1 p-3 sm:flex-row sm:gap-0",
            // Otherwise its padding leaves a gap above the Access tab.
            activeTab === "access" && "hidden md:flex"
          )}
        >
          {groups.map((group, i) => (
            <div
              key={group}
              className={cn(
                group !== activeTab && "hidden md:block",
                // Measured, not guessed: 20rem leaves ~251px of text width,
                // which holds the longest second line ("Minutes Mode in the
                // agenda view", ~200px) without wrapping.
                "sm:w-80 sm:px-2 sm:pt-2",
                i > 0 && "sm:border-l sm:border-border sm:pl-4"
              )}
            >
              {/* The active tab already names the section on mobile */}
              <p className={cn(MENU_COLUMN_LABEL_CLASS, "hidden px-2 md:block")}>
                {GROUP_LABELS[group]}
              </p>
              <div className="space-y-0.5">
                {menuActions
                  .filter((a) => a.group === group)
                  .map((action, rowIndex) => (
                    <div key={action.id}>
                      {action.separatorBefore && rowIndex > 0 && (
                        <div className="my-1.5 border-t border-border" />
                      )}
                      <ToolRow action={action} onRun={runAction} />
                      {action.after}
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer — one cell under each column, lined up with them: Delete
            under Board Tools, Meeting Status under Minutes. No rule between
            the two. On a phone this is the "Meeting" tab. */}
        <div
          className={cn(
            "flex flex-col gap-3 border-t border-border bg-muted/50 p-3 sm:flex-row sm:gap-0",
            // On mobile this is a tab rather than a footer band, so it loses
            // the rule and the tint that separated it from the tools above it.
            activeTab !== "access"
              ? "hidden md:flex"
              : "max-md:border-t-0 max-md:bg-transparent"
          )}
        >
          <div className="flex flex-col gap-2 sm:w-80 sm:px-2">
            <p className={cn(MENU_COLUMN_LABEL_CLASS, "mb-0 px-2")}>Meeting Status</p>
            {/* Built like a ToolRow: same box, indent and 28px glyph. */}
            <button
              type="button"
              data-tour="edit-delete-meeting"
              disabled={isDemo}
              onClick={() => {
                if (isDemo) return;
                close();
                onDeleteMeeting();
              }}
              className="group flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm font-medium text-destructive transition-colors enabled:hover:bg-[var(--surface)] disabled:cursor-not-allowed disabled:opacity-60 md:p-2"
            >
              <span className="flex size-7 shrink-0 items-center justify-center">
                <Trash2 className="size-7" strokeWidth={1.5} />
              </span>
              Delete Meeting
            </button>
          </div>

          {/* justify-end: the toggle sits level with the Delete row beside it,
              the heading above that row being the left cell's. */}
          <div className="flex flex-col justify-end sm:w-80 sm:px-2 sm:pl-4">
            {/* Drawn like the List / Cards switch in Draft Minutes (48px, 10px
                corners, white pill on a grey well) with three options. The
                current status keeps its own colour — that is what the colour
                means everywhere else. */}
            <div
              role="group"
              aria-label="Meeting status"
              className="inline-flex h-12 w-full items-center gap-0.5 rounded-lg p-1"
              style={{ background: "rgba(0,0,0,0.06)" }}
            >
              {statusOptions.map(({ key, label, color, action }) => {
                const isCurrent = meeting.status === key;
                const filled = isCurrent || pressedStatus === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-tour={`edit-status-${key.toLowerCase()}`}
                    disabled={isDemo || isCurrent || !action}
                    aria-pressed={isCurrent}
                    onPointerDown={() => {
                      if (isDemo || !action) return;
                      setPressedStatus(key);
                    }}
                    onPointerCancel={() => setPressedStatus(null)}
                    onPointerLeave={() => setPressedStatus(null)}
                    onClick={() => {
                      if (isDemo) return;
                      close();
                      action?.();
                    }}
                    className="h-full min-w-0 flex-1 whitespace-nowrap rounded-md px-2 text-center text-sm font-medium transition-[transform,background-color,color] duration-150 disabled:cursor-default enabled:cursor-pointer enabled:active:scale-[0.96]"
                    style={{
                      background: filled ? color : "transparent",
                      color: filled ? "white" : "var(--text-muted)",
                      boxShadow: filled ? "var(--shadow-sm)" : "none",
                      opacity: !isCurrent && !action ? 0.4 : 1,
                    }}
                  >
                    {key === "PUBLISHED" && isCurrent ? "Published" : label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </ResponsiveMenu>

      {/* Opened from the count above, which closes the menu first: a dialog
          inside an open menu fights it for focus. */}
      <Dialog open={showRoster} onOpenChange={setShowRoster}>
        <DialogContent className="max-w-md p-6 flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Board sign-ins</DialogTitle>
            <DialogDescription>
              {boardVisits?.publishedAt
                ? `Who has been in since the agenda was published on ${visitStamp(boardVisits.publishedAt)}. This is app activity, not proof anyone read the agenda — a member reading the emailed PDF or a printed packet will show as not signed in.`
                : meeting.status === "PUBLISHED"
                  ? "This agenda was published before sign-in tracking began, so there is no window to count from. Agendas published from now on will have one."
                  : "This meeting has not been published yet."}
            </DialogDescription>
          </DialogHeader>
          <ul className="-mx-1 max-h-80 overflow-y-auto">
            {boardVisits?.members.map((m) => {
              const stamp = visitStamp(m.lastVisitAt);
              return (
                <li
                  key={m.userId}
                  className="flex items-baseline justify-between gap-4 rounded-md px-3 py-1.5 text-sm"
                >
                  <span className={cn("min-w-0 truncate", !m.sincePublished && "text-muted-foreground")}>
                    {m.name ?? m.email}
                    {m.role === "BOARD_PRESIDENT" && (
                      <span className="ml-1.5 text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">
                        President
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 whitespace-nowrap text-xs tabular-nums",
                      m.sincePublished ? "text-muted-foreground" : "italic text-muted-foreground/80"
                    )}
                  >
                    {m.sincePublished ? stamp : stamp ? `Last in ${stamp}` : "Never signed in"}
                  </span>
                </li>
              );
            })}
            {boardVisits?.members.length === 0 && (
              <li className="px-3 py-2 text-sm text-muted-foreground">
                No board members on this district yet.
              </li>
            )}
          </ul>
        </DialogContent>
      </Dialog>

      {isSuperuser && (
        <NotifyBoardDialog
          open={showNotifyBoard}
          onOpenChange={setShowNotifyBoard}
          meetingId={meeting.id}
          prefix={prefix}
          onShared={(shared) =>
            setMeeting((m) => ({
              ...m,
              ...(shared.summary ? { aiSummaryVisibleToBoard: true } : {}),
              ...(shared.podcast ? { podcastAudioVisibleToBoard: true } : {}),
            }))
          }
        />
      )}

      {isSuperuser && (
        <NotifyPublicDialog
          open={showNotifyPublic}
          onOpenChange={setShowNotifyPublic}
          meetingId={meeting.id}
          prefix={prefix}
        />
      )}

      <Dialog open={showMotionOptions} onOpenChange={setShowMotionOptions}>
        <DialogContent className="max-w-md p-6 flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Motion Tracking (PDF)</DialogTitle>
            <DialogDescription>
              {isCommitteeMeeting
                ? "Committee attendees aren't always board members and don't take roll-call votes, so this defaults to blank rows to fill in by hand."
                : "Choose whether the printed sheet lists the board roster by name."}
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-3 rounded-md px-1 py-2 text-sm">
            <input
              type="checkbox"
              checked={motionIncludeNames}
              onChange={(e) => setMotionIncludeNames(e.target.checked)}
              className="mt-0.5 shrink-0"
              style={{ width: 16, height: 16 }}
            />
            <span>
              <span className="font-medium">Include board member names</span>
              <span className="block text-muted-foreground">
                Off prints blank rows for attendees to fill in, and skips roll-call blocks.
              </span>
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={() => setShowMotionOptions(false)}
              className="px-4 py-2 rounded-lg text-sm font-medium"
              style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)" }}
            >
              Cancel
            </button>
            <button
              onClick={() => {
                setShowMotionOptions(false);
                downloadPdf(
                  `${prefix}/api/meetings/${meeting.id}/motion-pdf?includeNames=${motionIncludeNames}`,
                  { label: "Motion Tracking (PDF)" }
                );
              }}
              className="px-4 py-2 rounded-lg text-sm font-medium text-white"
              style={{ background: "var(--primary-700)" }}
            >
              Download
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
