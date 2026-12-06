"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, Eye, MapPin, Mic, Pencil, Phone, Printer } from "lucide-react";
import type { Role } from "@/lib/types";
import type { ArchiveSearchResult } from "@/lib/db/queries";
import { useDownload } from "@/lib/use-download";
import { usePublicConfig } from "@/lib/public-config";
import { dispatchRouteSkeletonStart, progressWaitsForContent } from "@/lib/route-skeleton";
import { startProgress } from "@/lib/progress-bar";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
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
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { boardAudioWindowOpen, canCallAboutMeeting } from "@/lib/permissions";
import { PublicEmbargoBar, usePublicEmbargo } from "@/components/public-embargo-bar";
import { MeetingActionsMenuContent } from "@/app/(app)/dashboard/meeting-actions-menu";
import { usePacketOptionsPrefetch } from "@/lib/use-packet-options-prefetch";
import { useAgendaEditWarmup, agendaEditWarmupProps } from "@/lib/use-meeting-edit-prefetch";
import dynamic from "next/dynamic";

const BoardPacketOptionsModal = dynamic(
  () => import("@/components/board-packet-options-modal"),
  { ssr: false }
);
const PodcastPlayerModal = dynamic(() => import("@/app/(app)/dashboard/podcast-player-modal"), {
  ssr: false,
});
const PhoneBriefingDialog = dynamic(() => import("@/components/phone-briefing-dialog"), {
  ssr: false,
});

const PILL_GRID_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-5",
};

const statusConfig: Record<
  ArchiveSearchResult["status"],
  { label: string; variant: "warning" | "info" | "success" | "muted" }
> = {
  DRAFT: { label: "Draft", variant: "warning" },
  REVIEW: { label: "Review", variant: "info" },
  PUBLISHED: { label: "Published", variant: "success" },
  ARCHIVED: { label: "Archived", variant: "muted" },
};

/** Whole days from today (local midnight) to the meeting; negative once past. */
/**
 * A Link whose onClick calls stopPropagation (so the tile's own click-to-open
 * does not also fire) also hides the click from NavigationProgress's document
 * listener, so start the bar by hand.
 */
function startNavProgress(href: string) {
  startProgress(progressWaitsForContent(href) ? { awaitContentFor: href } : undefined);
}

function daysUntil(dateStr: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + "T00:00:00");
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function parseDateParts(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00");
  return {
    month: d.toLocaleDateString("en-US", { month: "short" }).toUpperCase(),
    day: d.getDate().toString().padStart(2, "0"),
    dayOfWeek: d.toLocaleDateString("en-US", { weekday: "long" }),
    full: d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
  };
}

interface ArchiveMeetingTileProps {
  meeting: ArchiveSearchResult;
  role: Role;
  prefix: string;
  isProEnabled: boolean;
  /** PUBLIC or READER — these see the Print-only view. */
  isPublicView: boolean;
  /** When 0, renders the guided-tour data-tour targets (archive page only). */
  index?: number;
  /** Show the "Matching Items" block (archive search only). */
  showMatchingItems?: boolean;
  /** The caller's number on file, for the Call me dialog; undefined = fetch it. */
  callPhone?: string | null;
  /**
   * PDF-only archive mode, anonymous viewer: the tile is a label and an agenda
   * PDF download. No View button, no title link and no click-through, because
   * the meeting page is Portal content and would answer "not found".
   */
  pdfOnly?: boolean;
}

export default function ArchiveMeetingTile({
  meeting,
  role,
  prefix,
  isProEnabled,
  isPublicView,
  index,
  showMatchingItems = false,
  callPhone,
  pdfOnly = false,
}: ArchiveMeetingTileProps) {
  const router = useRouter();
  const { download: downloadPdf } = useDownload();
  const { prefetch: prefetchPacketOptions, getPrefetched: getPrefetchedPacketOptions } =
    usePacketOptionsPrefetch(prefix);
  const warmEdit = useAgendaEditWarmup(prefix);
  const [packetOpen, setPacketOpen] = useState(false);
  const [packetMode, setPacketMode] = useState<"public" | "board">("public");

  const parts = parseDateParts(meeting.date);
  const viewHref = `${prefix}/meetings/${meeting.id}`;
  // Include the date in action labels so repeated meeting titles (e.g. several
  // "Regular Meeting" entries) don't produce identical accessible names on
  // links pointing to different meetings (WCAG 2.4.4 — Link Purpose).
  const meetingLabel = `${meeting.title}, ${parts.full}`;
  const isTopAdmin = role === "PLATFORM_ADMIN" || role === "SUPERUSER";
  // Board-capable roles see the Board agenda + packet options. Board agenda is
  // available on all plans; packets are Pro-only (gated separately by isProEnabled).
  const isBoardRole = role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN" || role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER";
  // Board-level viewer roles (no admin privileges) lose packet access and only
  // get the Meeting Summary print option when a meeting explicitly enables it.
  const isBoardMemberOnly = role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER";
  // Shared across every tile on the page: this component renders inside a
  // .map(), so a per-tile fetch meant one request per meeting for a payload
  // that is identical across all of them.
  const config = usePublicConfig(prefix);
  const aiItemSummaryEnabled = config?.aiItemSummaryEnabled === true;
  // Past meetings get "Call me" too — the beta is tested against agendas that
  // already exist, and the agent is told the meeting has happened and that it
  // has only the agenda, not the outcome. Same gate as the dashboard tiles;
  // the call route re-checks all of it.
  const [phoneBriefingOpen, setPhoneBriefingOpen] = useState(false);
  const canCallAbout =
    isProEnabled &&
    config?.aiPhoneBriefingEnabled === true &&
    meeting.status === "PUBLISHED" &&
    canCallAboutMeeting(role, meeting.phoneBriefingVisibleToBoard, meeting.date);

  // A published meeting that hasn't happened yet is rendered like the
  // dashboard's upcoming tile: dark date block, Podcast, and the "available to
  // the public in…" bar. Past meetings keep the light archive look.
  const isUpcomingPublished = meeting.status === "PUBLISHED" && daysUntil(meeting.date) >= 0;
  const embargoFor = usePublicEmbargo();
  const embargo = isUpcomingPublished ? embargoFor(meeting) : null;
  // Same rule as the dashboard's canViewPodcast: admins hear it as soon as it
  // exists, board members only once it is shared and the window is open.
  const [podcastOpen, setPodcastOpen] = useState(false);
  const canViewPodcast =
    isUpcomingPublished &&
    isProEnabled &&
    config?.aiPodcastEnabled === true &&
    meeting.hasPodcastAudio &&
    (isTopAdmin ||
      (isBoardMemberOnly &&
        meeting.podcastAudioVisibleToBoard &&
        boardAudioWindowOpen(meeting.date)));

  const showPrint = meeting.status === "PUBLISHED";
  const printMenuContent = (
    <MeetingActionsMenuContent
      meetingId={meeting.id}
      prefix={prefix}
      showBoardActions={isBoardRole}
      showPacketActions={isProEnabled && isBoardRole && !isBoardMemberOnly}
      showSummaryAction={aiItemSummaryEnabled && meeting.aiSummaryVisibleToBoard}
      showMinutesAction={meeting.hasMinutesFile}
      onDownload={downloadPdf}
      onPacket={(o) => { setPacketMode(o.mode); setPacketOpen(true); }}
    />
  );

  const editTile = isTopAdmin && (
    <Button
      variant="tonal"
      size="tile"
      {...(index === 0 ? { "data-tour": "archive-edit-btn" } : {})}
      onClick={(e) => {
        e.stopPropagation();
        const href = `${prefix}/meetings/${meeting.id}/edit`;
        dispatchRouteSkeletonStart(href);
        router.push(href);
      }}
      aria-label={`Edit agenda: ${meetingLabel}`}
      {...agendaEditWarmupProps(warmEdit, meeting.id)}
    >
      <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
      <span className={MEETING_TILE_LABEL}>Edit</span>
    </Button>
  );

  const status = statusConfig[meeting.status];

  return (
    <div {...(index === 0 ? { "data-tour": "archive-meeting-card" } : {})}>
      <Card
        className={cn(
          "relative z-10 overflow-hidden rounded-lg transition-shadow duration-200",
          !pdfOnly && "cursor-pointer hover:shadow-(--shadow-lg)",
          embargo && "rounded-br-none max-md:rounded-bl-none"
        )}
        onClick={() => {
          if (pdfOnly || window.innerWidth < 768) return;
          startNavProgress(viewHref);
          router.push(viewHref);
        }}
      >
        {/* Date header — mobile only. Dark for an upcoming published meeting
            (as on the dashboard), light for everything else. */}
        <div
          className={cn(
            "md:hidden w-full rounded-t-lg px-5 py-2.5",
            isUpcomingPublished ? "bg-primary-900 text-white" : "bg-primary-200 text-primary-900"
          )}
        >
          <span className="text-sm font-bold uppercase tracking-wide">
            {parts.dayOfWeek.slice(0, 3)}, {parts.month} {parts.day}
          </span>
        </div>

        <div className="flex items-stretch">
          {/* Date block — desktop only. Same 104px stack as upcoming tiles. */}
          <div
            className={cn(
              "hidden md:flex w-[104px] shrink-0 flex-col items-center justify-center self-stretch rounded-l-lg text-center",
              isUpcomingPublished ? "bg-primary-900 text-white" : "bg-primary-200 text-primary-900"
            )}
          >
            <p className={cn(MEETING_TILE_DATE_CAPTION, isUpcomingPublished ? "text-white/70" : "text-primary-900/70")}>
              {parts.month}
            </p>
            <p className={MEETING_TILE_DAY}>
              {parts.day}
            </p>
            <p className={cn(MEETING_TILE_DATE_CAPTION, isUpcomingPublished ? "text-white/65" : "text-primary-900/65")}>
              {parts.dayOfWeek.slice(0, 3)}
            </p>
          </div>

          {/* Square CTAs — desktop only, left of content */}
          <div className="hidden md:flex shrink-0 items-center gap-2 py-5 pl-5" onClick={(e) => e.stopPropagation()}>
            {editTile && (
              meeting.status === "PUBLISHED" ? (
                <Tooltip>
                  <TooltipTrigger asChild>{editTile}</TooltipTrigger>
                  <TooltipContent>Caution: meeting is published</TooltipContent>
                </Tooltip>
              ) : (
                editTile
              )
            )}
            {!pdfOnly && (
            <Button asChild variant="soft" size="tile">
              <Link
                {...(index === 0 ? { "data-tour": "archive-view-btn" } : {})}
                href={viewHref}
                aria-label={`View agenda: ${meetingLabel}`}
                onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                onPointerEnter={() => router.prefetch(viewHref)}
                onFocus={() => router.prefetch(viewHref)}
              >
                <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                <span className={MEETING_TILE_LABEL}>View</span>
              </Link>
            </Button>
            )}
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0 flex flex-col md:flex-row md:flex-wrap md:items-center gap-4 px-5 py-5">
            <div className={cn(MEETING_TILE_INFO, "flex-1")}>
                {pdfOnly ? (
                  <span className={MEETING_TILE_TITLE}>{meeting.title}</span>
                ) : (
                  <Link
                    href={viewHref}
                    onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                    className={cn(MEETING_TILE_TITLE, "hover:underline")}
                  >
                    {meeting.title}
                  </Link>
                )}
                <span className={cn("inline-flex items-center gap-1.5", MEETING_TILE_DETAILS)}>
                  <Clock className="size-4 shrink-0" strokeWidth={1.5} />
                  {meeting.time || <span className="opacity-35">—</span>}
                  {status && <Badge variant={status.variant}>{status.label}</Badge>}
                </span>
                <span className={cn("flex min-w-0 items-center gap-1", MEETING_TILE_DETAILS)}>
                  <MapPin className="size-4 shrink-0" strokeWidth={1.5} />
                  {meeting.location ? (
                    <span className="truncate" title={meeting.location}>{meeting.location}</span>
                  ) : (
                    <span className="opacity-35">—</span>
                  )}
                </span>
            </div>

            {/* Actions — mobile: equal columns sized to what actually renders; desktop: call/print tiles */}
            <div
              className={cn(
                "w-full shrink-0 grid gap-2 md:flex md:w-auto md:items-center md:gap-2",
                PILL_GRID_COLS[
                  (pdfOnly ? 0 : 1) +
                    (isTopAdmin ? 1 : 0) +
                    (canViewPodcast ? 1 : 0) +
                    (canCallAbout ? 1 : 0) +
                    (showPrint ? 1 : 0)
                ]
              )}
              onClick={(e) => e.stopPropagation()}
            >
              {isTopAdmin && (
                <Button
                  variant="tonal"
                  size="tileSm"
                  className="md:hidden"
                  onClick={(e) => {
                    e.stopPropagation();
                    const href = `${prefix}/meetings/${meeting.id}/edit`;
                    dispatchRouteSkeletonStart(href);
                    router.push(href);
                  }}
                  aria-label={`Edit agenda: ${meetingLabel}`}
                  {...agendaEditWarmupProps(warmEdit, meeting.id)}
                >
                  <Pencil className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                  <span className={MEETING_TILE_LABEL}>Edit</span>
                </Button>
              )}
              {!pdfOnly && (
                <Button asChild variant="soft" size="tileSm" className="md:hidden">
                  <Link
                    href={viewHref}
                    onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                    onPointerEnter={() => router.prefetch(viewHref)}
                    aria-label={`View agenda: ${meetingLabel}`}
                  >
                    <Eye className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>View</span>
                  </Link>
                </Button>
              )}
              {canViewPodcast && (
                <div className="min-w-0 md:shrink-0">
                  <Button
                    variant="soft"
                    size="tile"
                    className="hidden md:flex"
                    aria-label={`Play Podcast Briefing: ${meetingLabel}`}
                    onClick={() => setPodcastOpen(true)}
                  >
                    <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>Podcast Briefing</span>
                  </Button>
                  <Button
                    variant="soft"
                    size="tileSm"
                    className="md:hidden"
                    aria-label={`Play Podcast Briefing: ${meetingLabel}`}
                    onClick={() => setPodcastOpen(true)}
                  >
                    <Mic className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>Podcast Briefing</span>
                  </Button>
                </div>
              )}
              {canCallAbout && (
                <div className="min-w-0 md:shrink-0">
                  <Button
                    variant="soft"
                    size="tile"
                    className="hidden md:flex"
                    aria-label={`Phone Briefing about this meeting: ${meetingLabel}`}
                    onClick={() => setPhoneBriefingOpen(true)}
                  >
                    <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>Phone Briefing</span>
                  </Button>
                  <Button
                    variant="soft"
                    size="tileSm"
                    className="md:hidden"
                    aria-label={`Phone Briefing about this meeting: ${meetingLabel}`}
                    onClick={() => setPhoneBriefingOpen(true)}
                  >
                    <Phone className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                    <span className={MEETING_TILE_LABEL}>Phone Briefing</span>
                  </Button>
                </div>
              )}
              {showPrint && (
                <div className="min-w-0 md:shrink-0">
                  {isPublicView && !meeting.hasMinutesFile ? (
                    <>
                      <Button
                        {...(index === 0 ? { "data-tour": "archive-print-btn" } : {})}
                        variant="soft"
                        size="tile"
                        className="hidden md:flex"
                        aria-label={`Print agenda: ${meetingLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          downloadPdf(`${prefix}/api/meetings/${meeting.id}/agenda-pdf`, { label: "Agenda PDF" });
                        }}
                      >
                        <Printer className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                        <span className={MEETING_TILE_LABEL}>Print</span>
                      </Button>
                      <Button
                        variant="soft"
                        size="tileSm"
                        className="md:hidden"
                        aria-label={`Print agenda: ${meetingLabel}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          downloadPdf(`${prefix}/api/meetings/${meeting.id}/agenda-pdf`, { label: "Agenda PDF" });
                        }}
                      >
                        <Printer className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                        <span className={MEETING_TILE_LABEL}>Print</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onPointerEnter={() => prefetchPacketOptions(meeting.id)}>
                          <Button
                            {...(index === 0 ? { "data-tour": isPublicView ? "archive-print-btn" : "archive-print-menu" } : {})}
                            variant="soft"
                            size="tile"
                            className="hidden md:flex"
                            aria-label={`Print agenda: ${meetingLabel}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Printer className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                            <span className={MEETING_TILE_LABEL}>Print</span>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {printMenuContent}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onPointerEnter={() => prefetchPacketOptions(meeting.id)}>
                          <Button
                            variant="soft"
                            size="tileSm"
                            className="md:hidden"
                            aria-label={`Print agenda: ${meetingLabel}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Printer className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
                            <span className={MEETING_TILE_LABEL}>Print</span>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {printMenuContent}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Matching items (search) */}
        {showMatchingItems && meeting.matchingItems && meeting.matchingItems.length > 0 && (
          <div className="mx-5 mb-5 space-y-2 border-t border-border-light pt-3">
            <div className="text-[0.8125rem] font-medium uppercase tracking-[0.05em] text-text-light">
              Matching Items
            </div>
            {meeting.matchingItems.map((item) => (
              <Link
                key={item.id}
                href={`${prefix}/meetings/${meeting.id}#item-${item.id}`}
                onClick={(e) => { e.stopPropagation(); startNavProgress(viewHref); }}
                className="block rounded-lg border border-border-light bg-surface p-3 no-underline transition-colors hover:bg-surface-warm"
              >
                <div className="text-sm font-medium text-text">{item.title}</div>
                {item.description && (
                  <div className="mt-1 line-clamp-2 text-sm text-text-muted">{item.description}</div>
                )}
              </Link>
            ))}
          </div>
        )}
      </Card>
      {embargo && <PublicEmbargoBar countdown={embargo} radius="rounded-b-lg" />}

      {podcastOpen && (
        <PodcastPlayerModal
          open
          onOpenChange={(o) => {
            if (!o) setPodcastOpen(false);
          }}
          src={`${prefix}/api/meetings/${meeting.id}/podcast-audio`}
          title={meeting.title}
          subtitle={parts.full}
        />
      )}

      {phoneBriefingOpen && (
        <PhoneBriefingDialog
          prefix={prefix}
          meetingId={meeting.id}
          initialPhone={callPhone}
          onClose={() => setPhoneBriefingOpen(false)}
        />
      )}

      {packetOpen && (
        <BoardPacketOptionsModal
          meetingId={meeting.id}
          prefix={prefix}
          mode={packetMode}
          onClose={() => setPacketOpen(false)}
          onDownload={downloadPdf}
          prefetchedData={getPrefetchedPacketOptions(meeting.id)}
        />
      )}
    </div>
  );
}
