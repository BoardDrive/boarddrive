"use client";

/**
 * The minutes editors' left drawers, on one tab rail.
 *
 * This is the item editor's pattern, not a new one: `agenda-quick-nav.tsx`
 * already parks two edge tabs against the nav and pulls out one drawer at a
 * time (Agenda and AI Review). The tabs themselves are the same component
 * (`EdgeTab`) at the same width (`REVIEW_PANEL_WIDTH`) and the same offset
 * (`EDGE_TAB_TOP_PX`), so a secretary who has used one has used both.
 *
 *   Agenda      the same corpus the quick-nav drawer lists — sections as
 *               headings, items as the only thing you can click — except that
 *               here a click scrolls the sheet rather than changing route.
 *               A twelve-page minutes document had a scrollbar and nothing
 *               else; this is its outline.
 *   AI Minutes  the AI Minute Maker for the entry the sheet is on — one
 *               item (or section) at a time, fading as focus moves through
 *               the draft. Same drawer in Cards and List; Cards used to
 *               carry this column inside each card instead.
 *   AI Review   the draft checked against that run — where the two disagree
 *               about what happened. Its button is there wherever the
 *               district has the review. With no AI run yet it still checks
 *               spelling and grammar, and says the facts were not checked.
 *
 * All three drawers do one thing to the page: bring it up to a spot. None of
 * them edits anything — the record is only ever written on the sheet itself.
 *
 * Unlike the item editor's pair these are one component, because every panel
 * is mine: there is no second component to hand the tabs to via a portal, so
 * the wrapper simply slides and the tabs ride it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import {
  Bot,
  Download,
  FileText,
  Headphones,
  ListOrdered,
  Loader2,
  RefreshCw,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { CollapseChevronButton } from "@/components/collapse-chevron-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDownload } from "@/lib/use-download";
import { formatGeneratedDate } from "@/lib/minutes-generated-date";

import {
  REVIEW_PANEL_WIDTH,
  leftDockContentWidth,
} from "@/lib/ai-review-context";
import {
  EdgeTab,
  RAIL_SHEET_CLASS,
  RAIL_SHEET_FRAME_CLASS,
  RAIL_SHEET_HEADER_CLASS,
  SideRail,
} from "@/components/edge-tab";
import { useLeftDock } from "@/lib/left-dock-context";
import { useMeetingGuide } from "@/lib/meeting-guide-context";
import { useLeftDockPush } from "@/lib/use-left-dock-push";
import { splitTitle, toAlpha } from "@/lib/agenda-titles";
import { cn } from "@/lib/utils";
import { CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import {
  AiEntryPanel,
  type AiAgendaItem,
  type AiBlockLabel,
  type AiMinuteMakerData,
  type AiVoteResult,
  type ApplyMode,
} from "@/components/ai-minute-maker-output";
import { notesWithVersion } from "@/lib/minutes-apply";
import { segmentedFallbackNotice } from "@/lib/minutes-fallback";
import { itemStarKey, orderVotesByRotation, sectionStarKey } from "@/lib/motion-star";
import { minutesAckKey } from "@/lib/minutes-review-types";
import MinutesReviewPane from "./minutes-review-pane";
import ShelfPlayer, { type ShelfListenTarget } from "./shelf-player";
import AddRecordingDialog from "./add-recording-dialog";
import { SIDE_GAP_PX, sidePanelWidth } from "./side-panel";
import { useRole } from "@/lib/role-context";
import { listenWindow, type SourceWindow } from "@/lib/minutes-source-window";
import type { MinutesReviewState } from "./use-minutes-review";
import type { MinutesSection } from "@/lib/db/queries";

const CustomizeMinutesModal = dynamic(() => import("./customize-minutes-modal"), { ssr: false });

/**
 * The shelf header's icon buttons (Re-run, Close): the editor
 * row's rounded grey tile (`CHROME_BUTTON_STYLE`, the Edit Minutes X), at a
 * size that fits the shelf header.
 */
const SHELF_HEADER_BUTTON_CLASS =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-[filter] hover:brightness-95";

/** Shared with the item editor's drawers so moving between them never resizes the page. */
const PANEL_WIDTH = REVIEW_PANEL_WIDTH;
/**
 * How long the panel takes to slide. The item editor's own `SLIDE_MS`
 * (`quality-review-panel.tsx`) is this number and it is not exported, so it is
 * written again rather than guessed at — and it is also the `duration-300` on
 * the wrapper below and the 0.3s `margin-left` transition `#main-content`
 * already runs in globals.css, which is what makes the push travel with the
 * panel instead of after it.
 */
const SLIDE_MS = 300;
/** Remembered for the tab, the way the item editor's rail remembers its own. */
const OPEN_KEY = "bd-minutes-drawer";

/** Which pane the rail is showing. Exported so the editors' own
 *  `onOpenIdChange` handlers cannot fall behind a pane added here. */

/** The player's target before any placed entry is selected: the meeting from
 *  its start. Playing extends the span as it goes. */
const WHOLE_MEETING_KEY = "whole-meeting";
const WHOLE_MEETING_WINDOW: SourceWindow = { startMs: 0, endMs: 5 * 60_000, precision: "own" };

export type DrawerId = "agenda" | "ai" | "review";

/** The drawer's own title, and the aria-label on its shell. */
const DRAWER_LABEL: Record<DrawerId, string> = {
  agenda: "Agenda",
  ai: "Generated Minutes",
  review: "Minutes Quality Review",
};

export interface MinutesDrawersProps {
  /** The meeting, for the Transcript dialog's fetch. */
  meetingId: string;
  /** Visible sections, already filtered for privacy by the caller. */
  sections: MinutesSection[];
  /**
   * Short meeting date for the Agenda drawer title ("Agenda: Nov 1, 2026").
   * Format with month: "short", day: "numeric", year: "numeric".
   */
  meetingDateLabel: string;
  aiNotes: AiMinuteMakerData | null;
  /** AI document block for the entry the sheet is on — drives the focused panel. */
  highlightIdx: number | null;
  /** entity key ("item:<id>" / "section:<id>") of the entry the sheet is on. */
  activeKey: string | null;
  /** Bring the sheet up to an entry. */
  onJump: (entityKey: string) => void;
  /** An AI block was clicked — kept for callers that still wire a jump;
   *  the focused drawer no longer lists blocks to click. */
  onAiBlockClick?: (idx: number) => void;
  /** Agenda placement per AI block (aiBlockLabels): draws the AI column's
   *  section tiles and agenda item titles. Omitted: a flat list, as before. */
  aiBlockLabels?: Map<number, AiBlockLabel>;
  /** Which drawer is out. */
  onOpenIdChange?: (id: DrawerId | null) => void;
  /** Opens the generate modal. Omitted entirely hides the control — the aiError
   *  banner above the sheet is the only "start a first run" entry point. */
  onRegenerate?: () => void;
  /** A newer run is already working — swaps the button for a spinner so a
   *  second one can't be queued on top of it. */
  regenerating?: boolean;
  /** False until the page's first AI Minutes fetch has answered. Before then
   *  `aiNotes` is null because it has not loaded, not because there is none,
   *  and a restored AI drawer must not be switched away from. */
  aiLoaded?: boolean;
  /** Each item's current notes (HTML), for Append and for warning before
   *  Replace all overwrites anything. */
  itemNotes?: Record<string, { notes?: string }>;
  /** Write an item's notes. Omitted: the AI panel offers Copy only. */
  onUpdateItemNotes?: (itemId: string, html: string) => void;
  /** Write an item's or a section's Motion field from an AI motion quote.
   *  Omitted: motion quotes offer Copy only. */
  onUpdateMotion?: (target: { agendaItemId?: string; sectionId?: string }, text: string, mode: ApplyMode) => void;
  /**
   * When true, an open drawer always pushes the page over rather than sitting
   * on top of it — used when the writing surface fills the column so there is
   * no margin for a drawer to float in. Cards used to need this (full-bleed
   * AI | notes split); with AI in this drawer they share List's measured push.
   */
  cardsLayout?: boolean;
  /**
   * Open this drawer while set (e.g. the guided tour pointing at AI Minutes).
   * Does not fight a user who closes it — only applies while the value is set.
   */
  forceOpenId?: DrawerId | null;
  /**
   * The draft is finished (exported to Google Docs or finalized here), so there is no draft for the drawer to
   * follow and nothing to write into. The AI Minutes tab then shows in every
   * layout (Cards included) and lists the WHOLE run as one scrollable read-only
   * document, instead of the one entry the sheet is on — there is no sheet, so
   * that entry never exists.
   */
  showAllAi?: boolean;
  /** The board, and the motion tracker's rotation (who votes first on each
   *  motion, who votes last) — used to list each AI motion's votes in the
   *  order they were called. Omitted: alphabetical. */
  voteRoster?: {
    members: { id: string; name: string }[];
    votesLastMemberId: string | null;
    starAssignments: Record<string, string>;
  };
  /**
   * What the AI Minutes tab holds while there is no run: the "No AI Minutes
   * Generated Yet" tile with its Generate button, or a run's progress. Given,
   * the tab shows on every layout even with nothing generated — it is one of
   * the ways in to generating. Omitted (Minute Maker switched off, or the
   * finalized document): no run, no tab.
   */
  emptyAi?: React.ReactNode;
  /**
   * The AI Review drawer's state, hoisted to `minutes-editor-switch` so a run
   * survives a List / Cards switch. Null when the district has the capability
   * off — the tab is then not rendered at all.
   */
  review?: MinutesReviewState | null;
}

export default function MinutesDrawers({
  meetingId,
  sections,
  meetingDateLabel,
  aiNotes,
  highlightIdx,
  activeKey,
  onJump,
  aiBlockLabels,
  onOpenIdChange,
  onRegenerate,
  regenerating,
  aiLoaded = true,
  itemNotes,
  onUpdateItemNotes,
  onUpdateMotion,
  cardsLayout = false,
  forceOpenId = null,
  showAllAi = false,
  voteRoster,
  emptyAi,
  review,
}: MinutesDrawersProps) {
  // Cards and List both use this drawer for AI minutes. showAllAi flips the
  // body to the whole run (exported Google Doc — no sheet entry to follow).
  // With no run, the tab is where generating starts (emptyAi) on every layout.
  // Every button always shows, so their places never move. These say whether
  // there is anything behind them; a drawer with nothing says why instead.
  const aiAvailable = aiNotes != null || (aiLoaded && emptyAi != null);

  // The meeting player docked at the foot of this shelf (shelf-player.tsx).
  // It follows the entry the sheet is on — see `focusTarget` below. The
  // transcript and recording routes are SUPERUSER-only (they are every word
  // the room said, closed session included), and ADMIN can open this drawer,
  // so the player follows the routes rather than the drawer.
  const { role, tenantSlug } = useRole();
  const isSuperuser = role === "SUPERUSER";
  // What the player plays: the Minute Maker run's transcript and recording
  // when there is one, else a recording added only to listen to
  // (add-recording-dialog.tsx) — no transcript, no AI, every plan.
  const aiTranscriptId = aiNotes?.transcriptId ?? null;
  const [recording, setRecording] = useState<{ id: string } | null>(null);
  const [recordingVersion, setRecordingVersion] = useState(0);
  const [addRecordingOpen, setAddRecordingOpen] = useState(false);
  useEffect(() => {
    if (!isSuperuser) return;
    const controller = new AbortController();
    fetch(`${tenantSlug ? `/${tenantSlug}` : ""}/api/meetings/${meetingId}/recording`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { recording?: { id: string } | null } | null) => {
        if (!controller.signal.aborted) setRecording(body?.recording ? { id: body.recording.id } : null);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [isSuperuser, tenantSlug, meetingId, recordingVersion]);
  const recordingId = aiTranscriptId ? null : (recording?.id ?? null);
  const transcriptId = aiTranscriptId ?? recordingId;
  const canListen = isSuperuser && !!transcriptId;
  const { download } = useDownload();
  const apiPrefix = tenantSlug ? `/${tenantSlug}` : "";
  const [listen, setListen] = useState<ShelfListenTarget | null>(null);
  const [playerExpanded, setPlayerExpanded] = useState(false);
  // The rail's Listen button, and nothing else, turns the player on and off.
  // Which sheet is out (Agenda, Generated Minutes, Quality Review) decides
  // only where a docked player sits, never whether it is there.
  const [listenOn, setListenOn] = useState(false);
  const [playerPlaying, setPlayerPlaying] = useState(false);
  // `window` here is already the player's span (`listenWindow`): 10 seconds
  // before the AI's placement, not the minute the minutes model read.
  const listenTo = (block: { title: string; window: SourceWindow; whole?: boolean }, play: boolean) =>
    setListen((prev) => ({
      key: block.whole ? WHOLE_MEETING_KEY : `${block.window.startMs}-${block.window.endMs}`,
      title: block.title,
      window: block.window,
      n: (prev?.n ?? 0) + 1,
      play,
      whole: block.whole,
    }));
  // The whole-run view (minutes in Google, or finalized) has no sheet entry to
  // follow, so there each entry keeps its own Listen button.
  const openTranscript =
    canListen && showAllAi
      ? (block: AiAgendaItem & { sourceWindow: SourceWindow }) => {
          // The entry's own Listen pill is a request to listen: it switches the
          // player on, the same as the rail's button.
          setListenOn(true);
          listenTo({ title: block.title, window: listenWindow(block.sourceWindow) }, true);
        }
      : undefined;
  const listeningTo = showAllAi && playerPlaying ? (listen?.window ?? null) : null;
  const { setDockOpen, quickPanelsSuppressed } = useLeftDock();
  const { closeGuide } = useMeetingGuide();
  // Seeded straight from storage, the way the item editor's drawer is: this
  // component is imported with `ssr: false`, so there is no server markup for
  // a client-only value to disagree with, and reading it here means a drawer
  // left open paints open instead of flashing shut for a frame.
  // Customize Minutes is a dialog, not a drawer: it opens over the editor and
  // leaves whichever sheet is out where it was.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const openCustomizeMinutes = () => {
    setSettingsMounted(true);
    setSettingsOpen(true);
  };

  const [openId, setOpenId] = useState<DrawerId | null>(() => {
    try {
      const saved = sessionStorage.getItem(OPEN_KEY);
      return saved === "agenda" || saved === "ai" || saved === "review" ? saved : null;
    } catch {
      // Private mode, or storage disabled — the drawers just start closed.
      return null;
    }
  });

  /**
   * The drawer that is actually in the shell. It follows `openId` while one is
   * out, and lags it through the close animation so the panel slides away
   * carrying its own content instead of blanking a frame before it leaves.
   *
   * Both of these are assigned during render rather than from an effect, and
   * that ordering is the whole trick: an opening drawer has to mount, and paint
   * once off-screen, BEFORE the effect below asks for the frame that moves it.
   * Mount it from an effect instead and the mount and the flip land in the same
   * paint, with nothing for the browser to interpolate — which is what this
   * file used to do, one `{open && …}` at a time.
   */
  const [rendered, setRendered] = useState<DrawerId | null>(openId);
  /**
   * Whether the panel may sit at its open position. Seeded from the restored
   * `openId`: a drawer left open in this tab was already out when the page was
   * left, so it paints out rather than sliding in on every arrival. It is only
   * ever disarmed for the one paint that starts a closed → open slide.
   */
  const [armed, setArmed] = useState(openId !== null);

  if (openId !== null && openId !== rendered) {
    // Closed → open puts the panel on screen off to the left first. A swap
    // between two open drawers leaves it exactly where it is: the panel is
    // already out and only the body below changes, and sliding it away and
    // back for that reads as a stutter. (Same call the item editor's drawers
    // make with their `instant` flag, minus the second component.)
    if (rendered === null) setArmed(false);
    setRendered(openId);
  }

  const toggle = useCallback((id: DrawerId) => {
    setOpenId((prev) => {
      const next = prev === id ? null : id;
      try {
        if (next) sessionStorage.setItem(OPEN_KEY, next);
        else sessionStorage.removeItem(OPEN_KEY);
      } catch {
        /* nothing to remember is not worth failing the click over */
      }
      return next;
    });
  }, []);

  /** Same job as clicking the open tab's chevron — another way out of the sheet. */
  const closeDrawer = useCallback(() => {
    setOpenId(null);
    try {
      sessionStorage.removeItem(OPEN_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  // Without an AI run the review still has its writing pass to give.
  const reviewAvailable = review != null;

  const open = openId !== null;

  /**
   * Where the panel belongs right now. `open` alone starts the close: the
   * transform goes back in the same render the click lands in, and the mount
   * is what waits (below) for the slide to finish.
   */
  const shown = open && armed;
  // Only while the player is on: the page gives up its right-hand strip for
  // the panel, never for nothing. Re-measured when a sheet comes or goes.
  const shelfVisible = shown && !quickPanelsSuppressed;
  // A recording has no transcript to fill a panel's height, so it stays
  // docked (or floats) rather than taking the right-hand strip.
  const sideWidth = useSideRoom(canListen && !recordingId && !!listen && listenOn, shelfVisible, rendered !== null);

  /**
   * Arm the panel one frame after it mounts, which is what gives the browser
   * two different transforms to transition between.
   *
   * The first run is always a no-op — `wasOpen` starts at whatever storage
   * restored — so a drawer that was left open never slides in on arrival, and
   * a drawer-to-drawer swap never reaches here at all.
   */
  const wasOpen = useRef(open);
  const slideRaf = useRef(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (open) {
      slideRaf.current = requestAnimationFrame(() => setArmed(true));
      return;
    }
    // `shown` has already gone false with `open`, so the panel is on its way
    // out — hold the mount until it has finished going.
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setRendered(null);
    }, SLIDE_MS);
  }, [open]);

  // Leaving the page mid-slide must not land a state update on a gone component.
  useEffect(
    () => () => {
      if (slideRaf.current) cancelAnimationFrame(slideRaf.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    onOpenIdChange?.(openId);
  }, [openId, onOpenIdChange]);

  // Deferred: the review GET used to run on page mount and competed with
  // first-paint minutes. Load only when the AI Review drawer actually opens.
  useEffect(() => {
    if (openId === "review" && reviewAvailable) review?.ensureLoaded();
  }, [openId, review, reviewAvailable]);


  // Guided tour (and anything else) that needs the AI panel visible.
  useEffect(() => {
    if (!forceOpenId) return;
    setOpenId(forceOpenId);
    setRendered(forceOpenId);
    setArmed(true);
    try {
      sessionStorage.setItem(OPEN_KEY, forceOpenId);
    } catch {
      /* nothing to remember is not worth failing over */
    }
  }, [forceOpenId]);

  // ── Replace / Append from the AI panel into the item's notes ─────────
  const currentNotes = useCallback(
    (itemId: string) => itemNotes?.[itemId]?.notes ?? "",
    [itemNotes],
  );
  const applyVersion = useCallback(
    (itemId: string, text: string, mode: ApplyMode) => {
      if (!onUpdateItemNotes) return;
      onUpdateItemNotes(itemId, notesWithVersion(currentNotes(itemId), text, mode));
    },
    [onUpdateItemNotes, currentNotes],
  );

  // Each AI motion's votes in calling order. The block's key is the same
  // "item:<id>" / "section:<id>" the rotation is stored under.
  const orderVotes = useCallback(
    (block: AiAgendaItem, votes: AiVoteResult["individualVotes"]) => {
      if (!voteRoster || !voteRoster.members.length) return votes;
      const key = block.agendaItemId
        ? itemStarKey(block.agendaItemId)
        : block.sectionId
          ? sectionStarKey(block.sectionId)
          : null;
      return orderVotesByRotation(
        votes,
        voteRoster.members,
        voteRoster.votesLastMemberId,
        key ? voteRoster.starAssignments[key] ?? null : null,
      );
    },
    [voteRoster],
  );

  /*
   * The AI drawer follows the sheet: one entry at a time. Focusing a notes
   * or motion field (or jumping from the Agenda outline) swaps the panel to
   * that entry's AI minutes, with a short fade so the change reads as the
   * same panel rather than a jump cut.
   */
  const focusKind = activeKey?.startsWith("section:")
    ? ("section" as const)
    : activeKey?.startsWith("item:")
      ? ("item" as const)
      : null;
  const focusId = activeKey && focusKind ? activeKey.slice(focusKind.length + 1) : null;
  const focusedBlocks = useMemo(() => {
    if (!aiNotes || highlightIdx == null) return [];
    const block = aiNotes.minutesOutput.agendaItems[highlightIdx];
    return block ? [{ block, offAgenda: false }] : [];
  }, [aiNotes, highlightIdx]);
  const focusTitle = useMemo(() => {
    if (!activeKey || !focusKind || !focusId) return null;
    for (const section of sections) {
      if (focusKind === "section" && section.id === focusId) {
        return splitTitle(section.title).name || section.title;
      }
      if (focusKind === "item") {
        const item = section.items.find((i) => i.id === focusId);
        if (item) return item.title;
      }
    }
    return aiBlockLabels && highlightIdx != null
      ? (aiBlockLabels.get(highlightIdx)?.itemTitle ??
          aiBlockLabels.get(highlightIdx)?.sectionName ??
          null)
      : null;
  }, [activeKey, focusKind, focusId, sections, aiBlockLabels, highlightIdx]);

  // Where the player should sit: the part of the meeting the entry on the
  // sheet was written from. Paused, the player moves there as the sheet does,
  // so Play starts where she is looking. Playing, it stays put and offers
  // "Jump to" — she is often typing into another entry while she listens.
  // Adjusted while rendering, not in an effect, so the player never renders
  // a frame at the old entry.
  const focusTarget = useMemo(() => {
    const block = focusedBlocks[0]?.block;
    if (!canListen || showAllAi || !block?.sourceWindow) return null;
    const window = listenWindow(block.sourceWindow);
    return {
      key: `${window.startMs}-${window.endMs}`,
      title: focusTitle ?? block.title,
      window,
    };
  }, [canListen, showAllAi, focusedBlocks, focusTitle]);
  if (focusTarget && !playerPlaying && focusTarget.key !== listen?.key) {
    listenTo(focusTarget, false);
  } else if (canListen && !focusTarget && !listen) {
    // The recording is there for every section, not only the entries the AI
    // placed: with nothing placed under the cursor yet, the player opens on
    // the meeting from the start. Once it has an entry it keeps it when focus
    // moves somewhere without one.
    listenTo({ title: "Full meeting", window: WHOLE_MEETING_WINDOW, whole: true }, false);
  }
  const jumpTarget = focusTarget && playerPlaying && focusTarget.key !== listen?.key ? focusTarget : null;

  // When the sheet's active entry moves (focusing a notes field, or a jump
  // from the Agenda outline / an AI block), keep the Agenda outline on that
  // row. Scroll alone never changes the active entry — that was flashing the
  // AI minutes through every entry on the way past.
  useEffect(() => {
    if (openId !== "agenda" || !activeKey) return;
    const el = document.querySelector(`[data-outline-entity="${activeKey}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeKey, openId]);

  // Claim the panel, its shell padding and the tab rail — all three sit past
  // the nav into the page, and without the last two the sheet slides under
  // the tabs. On a window wide enough that the drawer lands in margin the
  // sheet was never using, claim nothing and let it sit there instead.
  //
  // The claim follows the PANEL (`rendered`), not the request (`openId`).
  // `#main-content` eases its margin over the same 0.3s, so taking the claim
  // as the panel starts moving in has the page travel with it. Releasing it on
  // `openId` instead would give the room back at the top of the close — the
  // sheet would jump left while the panel was still sitting on top of it — so
  // the drop to the idle peek waits for `rendered` to clear at the end of the
  // slide, and the two movements stay one movement.
  const docked = rendered !== null;
  const dockClaim = leftDockContentWidth(PANEL_WIDTH);
  const measuredPush = useLeftDockPush(dockClaim, docked);
  const pushing = cardsLayout ? docked : measuredPush;

  useEffect(() => {
    if (docked) {
      // collapseNav is false throughout: this page keeps the full sidebar,
      // the same as the agenda editor. Asking for a rail here would collapse
      // it the moment a drawer opens.
      setDockOpen("minutes-drawers", true, pushing ? dockClaim : 0, {
        collapseNav: false,
        overlay: !pushing,
      });
    } else {
      // Closed: nothing to claim. The rail of panel buttons is the nav's
      // (SideRail), so the nav reserves it.
      setDockOpen("minutes-drawers", false);
    }
    return () => setDockOpen("minutes-drawers", false);
  }, [docked, pushing, dockClaim, setDockOpen]);

  // Escape closes, like the app's other overlays — but not under Minutes
  // Settings, whose own Escape is the one meant.
  const dialogOpen = settingsOpen;
  useEffect(() => {
    if (!open || dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dialogOpen]);

  const jump = useCallback(
    (key: string) => {
      onJump(key);
    },
    [onJump],
  );


  // What the AI Review tab's badge counts.
  const acked = new Set((review?.data?.acks ?? []).map((a) => a.key));
  const openFindingCount = (review?.data?.content.findings ?? []).filter(
    (f) => !acked.has(minutesAckKey(f)),
  ).length;

  // A sheet the Guide (or Help) is covering is not showing: its button reads
  // closed, and a click brings the sheet back and takes the Guide away.
  const tabClick = (id: DrawerId) => () => {
    closeGuide();
    if (openId === id && quickPanelsSuppressed) return;
    toggle(id);
  };
  const tabOpen = (id: DrawerId) => openId === id && !quickPanelsSuppressed;

  // The meeting player's button, at the foot of the rail where other pages
  // have the Guide. Open means the player is on. It is a switch of its own:
  // it opens no sheet, and no sheet button changes it.
  const listenOpen = listenOn;
  const hidePlayer = () => {
    setListenOn(false);
    setPlayerExpanded(false);
    setPlayerPlaying(false);
  };
  const toggleListen = () => {
    if (listenOpen) return hidePlayer();
    // Nothing to play yet: the button is where the recording is added.
    if (!canListen) return setAddRecordingOpen(true);
    setListenOn(true);
  };

  const tabRail = (
    <>
      <EdgeTab
        label="Agenda"
        icon={ListOrdered}
        tourTarget="minutes-tab-agenda"
        open={tabOpen("agenda")}
        onClick={tabClick("agenda")}
        ariaLabel={tabOpen("agenda") ? "Close the agenda outline" : "Open the agenda outline"}
      />
      <EdgeTab
        label="Generated Minutes"
        icon={FileText}
        tourTarget="minutes-tab-ai"
        open={tabOpen("ai")}
        onClick={tabClick("ai")}
        ariaLabel={tabOpen("ai") ? "Close Generated Minutes" : "Open Generated Minutes"}
        /* No count. It used to carry the number of agenda items in the AI
           record, which is the agenda's own length restated — nothing a
           reader would act on. A pill earns its place when it names work
           that is waiting, which is what the AI Review tab's does. */
      />
      <EdgeTab
        label="Quality Review"
        icon={ShieldCheck}
        tourTarget="minutes-tab-review"
        open={tabOpen("review")}
        onClick={tabClick("review")}
        ariaLabel={tabOpen("review") ? "Close Minutes Quality Review" : "Open Minutes Quality Review"}
        // Unacknowledged findings only: a badge that kept counting the ones
        // the secretary has already cleared would never go down, and the
        // point of the Seen tab is that it does.
        badge={openFindingCount > 0 ? openFindingCount : undefined}
      />
      <EdgeTab
        label="Customize Minutes"
        icon={Settings}
        tourTarget="minutes-tab-settings"
        open={settingsOpen}
        onClick={openCustomizeMinutes}
        ariaLabel="Open Customize Minutes"
      />
    </>
  );

  // Portal to document.body: these sit in the gutter between the sidebar and
  // #main-content, and main's overflow-x-clip would swallow the edge tabs
  // (leaving only the 5px peek visible and unclickable).
  if (typeof document === "undefined") return null;

  // The player, docked at the shelf's foot or — when the page has room right
  // of its column — in a panel of its own there, with the transcript open.
  // Moving between the two remounts it (the window was resized, or the
  // shelf pushed the page), which stops playback; that is rare enough.
  const player = (place: "shelf" | "side" | "floating") =>
    listen && transcriptId ? (
      <ShelfPlayer
        // A new run is a different recording: start a fresh player.
        key={transcriptId}
        meetingId={meetingId}
        transcriptId={transcriptId}
        prefix={tenantSlug ? `/${tenantSlug}` : ""}
        target={listen}
        expanded={place === "side" || playerExpanded}
        onExpandedChange={setPlayerExpanded}
        onPlayingChange={setPlayerPlaying}
        jumpTo={jumpTarget}
        onJump={() => jumpTarget && listenTo(jumpTarget, true)}
        side={place === "side"}
        floating={place === "floating"}
        recordingId={recordingId ?? undefined}
        onChangeRecording={recordingId ? () => setAddRecordingOpen(true) : undefined}
        // Hidden, not forgotten: it keeps following the sheet and comes
        // back from the rail's Listen button.
        onClose={hidePlayer}
      />
    ) : null;

  return createPortal(
    <>
      {/* The buttons live in the nav's side-panel rail, beside the sidebar,
          whichever drawer is out. */}
      <SideRail id="minutes-drawers">{tabRail}</SideRail>
      {isSuperuser && (
        <SideRail id="minutes-listen" className="order-last mt-auto">
          <EdgeTab
            label="Listen"
            icon={Headphones}
            open={listenOpen}
            onClick={toggleListen}
            ariaLabel={
              listenOpen
                ? "Hide the meeting player"
                : canListen
                  ? "Show the meeting player"
                  : "Add the meeting recording"
            }
            // The player's navy, as a tile of its own wherever the player is.
            tone="dark"
          />
        </SideRail>
      )}
      {settingsMounted && <CustomizeMinutesModal open={settingsOpen} onOpenChange={setSettingsOpen} />}
      {isSuperuser && (
        <AddRecordingDialog
          open={addRecordingOpen}
          onOpenChange={setAddRecordingOpen}
          meetingId={meetingId}
          prefix={apiPrefix}
          replacing={!!recording}
          onAdded={() => {
            setRecordingVersion((v) => v + 1);
            setListenOn(true);
          }}
        />
      )}

      {/* Same shell as help / quality-review / agenda-quick-nav: top AND bottom
          so the column gets a real viewport height. Anchoring only to bottom
          (the old shape) let the panel grow with its content from the bottom
          edge — tabs painted near the floor on first paint, then the column
          spilled off the top of the browser. Desktop only, like the tabs. */}
      {docked && (
        <div
          // What the side panel's measurement clears (useSideRoom). This
          // shell never moves — the sheet slides inside it — so its edge is
          // where the sheet will be, not where the slide has got to.
          // Present for as long as the sheet holds its dock (through the
          // slide out, until the page's push is released), so the column's
          // inset and the push change in the same moment.
          data-minutes-shelf={quickPanelsSuppressed ? undefined : ""}
          className={cn(
            "pointer-events-none fixed inset-x-0 bottom-0 z-30 hidden",
            "top-[calc(3.5rem+var(--banner-offset,0px))]",
            "md:flex md:inset-x-auto md:overflow-hidden md:top-[var(--banner-offset,0px)]",
            "md:left-[var(--panel-dock-left,var(--sidebar-width,0px))] md:pb-4 md:pl-0 md:pt-[43px]",
          )}
        >
          {/* The shell above does not move and stays put for the whole of a
              close; the slide is this transform, the way the item editor's
              drawers do it. The nav (and its side-panel rail) is z-40
              against this z-30, so the closed position is behind it.
              Suppressed (Help / Do It For Me open) rides the same transform
              off screen without touching `shown`, so it slides back the
              moment the sheet on top of it closes. */}
          <div
            className={cn(
              "pointer-events-auto relative flex h-full min-h-0 w-full md:w-[var(--md-width)]",
              RAIL_SHEET_FRAME_CLASS,
              "transition-transform duration-300 ease-in-out motion-reduce:transition-none",
              shown && !quickPanelsSuppressed
                ? "translate-x-0"
                // Past its own width by the shell's 1rem inset, so it ends
                // fully behind the nav rather than 1rem short of it.
                : "-translate-x-full md:-translate-x-[calc(100%+1rem)]",
            )}
            style={{ "--md-width": `${PANEL_WIDTH}px` } as React.CSSProperties}
          >
            <aside
              role="complementary"
              aria-label={DRAWER_LABEL[rendered ?? "agenda"]}
              className={cn("flex h-full min-h-0 w-full flex-col", RAIL_SHEET_CLASS)}
            >
              <div className={cn("shrink-0", RAIL_SHEET_HEADER_CLASS)}>
                {rendered === "ai" && (
                  <span
                    aria-hidden
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--shad-muted))] text-text-muted"
                  >
                    <Bot className="size-[1.15rem]" strokeWidth={2.25} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div
                    className="truncate text-[1.0625rem] font-semibold tracking-tight text-primary-900"
                    style={{ fontFamily: "var(--font-display)" }}
                    data-tour={rendered === "ai" ? "minutes-drawer-ai" : undefined}
                  >
                    {rendered === "agenda"
                      ? `Agenda: ${meetingDateLabel}`
                      : DRAWER_LABEL[rendered ?? "agenda"]}
                  </div>
                  {/* Which run this is sits under the title, beside the control
                      that replaces it, so it is in view without scrolling the
                      shelf or looking past the player docked at its foot. */}
                  {rendered === "ai" && aiNotes && (() => {
                    const generated =
                      `Generated ${formatGeneratedDate(aiNotes.generatedAt)}` +
                      (aiNotes.model ? ` · ${aiNotes.model}` : "");
                    return (
                      <div className="truncate text-xs text-text-muted" title={generated}>
                        {generated}
                      </div>
                    );
                  })()}
                </div>
                {/* Square icon buttons with the editor row's grey tile fill. */}
                {rendered === "ai" && aiNotes && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="Download AI Minutes or transcript"
                        title="Download"
                        className={SHELF_HEADER_BUTTON_CLASS}
                        style={CHROME_BUTTON_STYLE}
                      >
                        <Download className="size-[18px]" strokeWidth={1.75} aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={() =>
                          download(`${apiPrefix}/api/meetings/${meetingId}/ai-minutes-pdf`, { label: "AI Minutes (PDF)" })
                        }
                      >
                        <Bot aria-hidden />
                        AI Minutes (PDF)
                      </DropdownMenuItem>
                      {/* The transcript is SUPERUSER-only, like the player. */}
                      {canListen && aiTranscriptId && (
                        <DropdownMenuItem
                          onSelect={() =>
                            download(
                              `${apiPrefix}/api/meetings/${meetingId}/transcript-pdf?transcriptId=${transcriptId}`,
                              { label: "Transcript (PDF)" }
                            )
                          }
                        >
                          <FileText aria-hidden />
                          Transcript (PDF)
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {rendered === "ai" && aiNotes && onRegenerate && (
                  <button
                    type="button"
                    data-tour="narrative-generate"
                    onClick={onRegenerate}
                    disabled={regenerating}
                    aria-busy={regenerating}
                    aria-label={regenerating ? "Generating AI Minutes…" : "Re-run AI Minutes"}
                    title={regenerating ? "Generating AI Minutes…" : "Re-run AI Minutes"}
                    className={cn(SHELF_HEADER_BUTTON_CLASS, "disabled:cursor-default disabled:opacity-60")}
                    style={CHROME_BUTTON_STYLE}
                  >
                    {regenerating ? (
                      <Loader2 className="size-[18px] animate-spin" strokeWidth={1.75} aria-hidden />
                    ) : (
                      <RefreshCw className="size-[18px]" strokeWidth={1.75} aria-hidden />
                    )}
                  </button>
                )}
                {rendered === "review" && aiNotes && (
                  <div className="shrink-0 text-xs text-text-light">vs. AI Minutes</div>
                )}
                <CollapseChevronButton
                  onClick={closeDrawer}
                  label={
                    rendered === "agenda"
                      ? `Close Agenda: ${meetingDateLabel}`
                      : `Close ${DRAWER_LABEL[rendered ?? "agenda"]}`
                  }
                />
              </div>

              <div className="relative flex min-h-0 flex-1 flex-col">
              {rendered === "review" && !review ? (
                <div className="px-5 py-4 text-base text-text-muted">
                  <p>
                    Minutes Quality Review checks your draft against the AI Minutes, flagging
                    where they disagree about votes, motions and who moved or seconded. It
                    isn&apos;t turned on for your district.
                  </p>
                </div>
              ) : rendered === "review" && review ? (
                /* The pane owns its own scroller and footer — the drawer only
                   lends it the shell, the same as the other two panes. */
                <MinutesReviewPane
                  review={review}
                  onJump={jump}
                  hasAiMinutes={aiNotes != null}
                  onOpenAiMinutes={aiAvailable ? () => setOpenId("ai") : undefined}
                />
              ) : rendered === "ai" ? (
                <>
                  <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                    {!aiNotes &&
                      (emptyAi ??
                        (aiLoaded && (
                          <p className="text-base text-text-muted">
                            AI Minutes are drafted by the AI Minute Maker from the meeting&apos;s
                            recording or transcript. There are none for this meeting, and the
                            Minute Maker isn&apos;t available here: it is off for your district, or
                            these minutes have moved to Google Docs.
                          </p>
                        )))}
                    {aiNotes && showAllAi && (
                      <p className="mb-4 text-base text-text-muted">
                        The full AI minutes for this meeting. The draft is finished, so these are read-only — use Copy to take a version across.
                      </p>
                    )}
                    {aiNotes && showAllAi && (
                      <div className="space-y-8">
                        {aiNotes.minutesOutput.agendaItems.map((block, idx) => {
                          const label = aiBlockLabels?.get(idx);
                          const heading = label?.itemTitle ?? label?.sectionName ?? block.title;
                          return (
                            <section key={idx}>
                              {heading && (
                                <h4 className="mb-3 text-base font-semibold text-primary-900">{heading}</h4>
                              )}
                              <AiEntryPanel
                                blocks={[{ block, offAgenda: false }]}
                                kind={label?.itemTitle ? "item" : "section"}
                                orderVotes={voteRoster ? orderVotes : undefined}
                                onOpenTranscript={openTranscript}
                                listeningTo={listeningTo}
                              />
                            </section>
                          );
                        })}
                      </div>
                    )}
                    {aiNotes && !showAllAi && (
                      <div key={activeKey ?? "idle"} className="minutes-ai-focus">
                        {!activeKey || !focusKind || !focusId ? (
                          <p className="text-base text-text-muted">
                            Select an entry in the draft to see its AI minutes.
                          </p>
                        ) : (
                          <>
                            {focusTitle && (
                              <h4 className="mb-3 text-base font-semibold text-primary-900">{focusTitle}</h4>
                            )}
                            <AiEntryPanel
                              blocks={focusedBlocks}
                              kind={focusKind}
                              orderVotes={voteRoster ? orderVotes : undefined}
                              onApplyNotes={
                                onUpdateItemNotes && focusKind === "item"
                                  ? (text, mode) => applyVersion(focusId, text, mode)
                                  : undefined
                              }
                              onApplyMotion={
                                onUpdateMotion
                                  ? (text, mode) =>
                                      onUpdateMotion(
                                        focusKind === "section"
                                          ? { sectionId: focusId }
                                          : { agendaItemId: focusId },
                                        text,
                                        mode,
                                      )
                                  : undefined
                              }
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  {aiNotes?.segmentedFallback && (
                    <p className="shrink-0 border-t border-border-light bg-surface-warm px-5 py-2 text-xs text-text-muted">
                      {segmentedFallbackNotice(aiNotes.segmentedFallback)}
                    </p>
                  )}
                </>
              ) : (
                /* Same footprint as the agenda editor's quick view
                   (`items/agenda-quick-nav.tsx`): numbered blue badge per
                   section, items hung off a tree line. The difference is
                   that here a section heading is a target too — the sheet
                   has a place for section notes and motions to jump to. */
                <nav aria-label="Agenda outline" className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
                  {sections.map((section, sectionIndex) => {
                    const { prefix, name } = splitTitle(section.title);
                    const sectionKey = `section:${section.id}`;
                    const items = section.items
                      .map((item, itemIndex) => ({ item, itemIndex }))
                      .filter(({ item }) => !item.isPrivate);
                    return (
                      <div key={section.id} className={cn(sectionIndex > 0 && "mt-3")}>
                        <OutlineSection
                          entityKey={sectionKey}
                          number={prefix || String(sectionIndex + 1)}
                          title={name || section.title}
                          active={activeKey === sectionKey}
                          onClick={() => jump(sectionKey)}
                        />
                        {items.length > 0 && (
                          <div
                            className="mb-1 mt-0.5 ml-5 flex flex-col gap-0.5"
                            style={{ borderLeft: `1.5px solid ${TREE_LINE}` }}
                          >
                            {items.map(({ item, itemIndex }) => {
                              const { prefix: letter, name: itemName } = splitTitle(item.title);
                              const itemKey = `item:${item.id}`;
                              return (
                                <OutlineItem
                                  key={item.id}
                                  entityKey={itemKey}
                                  letter={letter || toAlpha(itemIndex)}
                                  title={itemName || item.title}
                                  active={activeKey === itemKey}
                                  onClick={() => jump(itemKey)}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </nav>
              )}
              {/* Docked at the foot of whichever sheet is out. */}
              {canListen && listenOn && sideWidth === null && player("shelf")}
              </div>
            </aside>
          </div>
        </div>
      )}
      {canListen && listenOn && sideWidth !== null && (
        <div
          className="fixed bottom-4 right-4 z-30 top-[calc(var(--banner-offset,0px)+1rem)]"
          style={{ width: sideWidth }}
        >
          {player("side")}
        </div>
      )}
      {/* No sheet out and no room on the right: where a sheet would sit, at
          the foot of the rail's column, at a sheet's width. */}
      {canListen && listenOn && sideWidth === null && !docked && (
        <div
          className={cn(
            "fixed bottom-4 z-30 hidden md:block",
            "left-[calc(var(--panel-dock-left,var(--sidebar-width,0px))+0.375rem)]",
            playerExpanded && "top-[calc(var(--banner-offset,0px)+43px)]",
          )}
          style={{ width: PANEL_WIDTH - 12 }}
        >
          {player("floating")}
        </div>
      )}
    </>,
    document.body,
  );
}

function useSideRoom(enabled: boolean, shelfVisible: boolean, docked: boolean): number | null {
  const [room, setRoom] = useState<{ width: number; inset: number } | null>(null);
  // Before paint: the player's first frame is already in its place, not a
  // frame docked in the sheet before it moves to the side.
  useLayoutEffect(() => {
    if (!enabled) return;
    const area = document.querySelector<HTMLElement>("[data-side-area]");
    if (!area) return;
    const main = document.getElementById("main-content");
    const measure = () => {
      const rect = area.getBoundingClientRect();
      // Where the area WILL start, not where the page's push animation has
      // got to: #main-content eases its margin to --sidebar-width (0.3s),
      // and the variable holds the end value from the first frame. Reading
      // the moving box gave one answer mid-slide and another at its end, and
      // the column visibly went one way and back.
      let left = rect.left;
      const target = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"));
      if (main && window.innerWidth >= 768 && Number.isFinite(target)) {
        left += target - main.getBoundingClientRect().left;
      }
      // The visible part only: the area may run under a fixed panel edge.
      const right = Math.min(rect.right, document.documentElement.clientWidth);
      // On a wide window the shelf does not push the page — it sits in the
      // margin beside a centred column. Re-centring the column for the side
      // panel would slide it under the shelf, so the column's space starts
      // past the shelf's edge. The shell is measured, not the sliding sheet
      // inside it, so this too is the end position.
      const shelf = document.querySelector<HTMLElement>("[data-minutes-shelf]");
      const shelfRight = shelf ? shelf.getBoundingClientRect().right + SIDE_GAP_PX : 0;
      const inset = Math.max(0, Math.round(shelfRight - left));
      const width = sidePanelWidth(right - left - inset);
      setRoom((prev) =>
        width === null ? null : prev && prev.width === width && prev.inset === inset ? prev : { width, inset },
      );
    };
    measure();
    window.addEventListener("resize", measure);
    // The push and the dock position are published as variables on <html>
    // (nav-bar.tsx): measure again the moment they change, once, from their
    // end values — never per frame.
    const rootStyle = new MutationObserver(measure);
    rootStyle.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => {
      window.removeEventListener("resize", measure);
      rootStyle.disconnect();
    };
  }, [enabled, shelfVisible, docked]);
  const side = enabled ? room : null;
  // The strips the page sets aside: the panel plus a gap either side on the
  // right, and on the left whatever of the shelf overlaps the page.
  const reserve = side ? side.width + 2 * SIDE_GAP_PX : null;
  const inset = side?.inset ?? 0;
  useEffect(() => {
    const root = document.documentElement.style;
    if (reserve === null) {
      root.removeProperty("--minutes-side-reserve");
      root.removeProperty("--minutes-side-inset");
    } else {
      root.setProperty("--minutes-side-reserve", `${reserve}px`);
      root.setProperty("--minutes-side-inset", `${inset}px`);
    }
    return () => {
      root.removeProperty("--minutes-side-reserve");
      root.removeProperty("--minutes-side-inset");
    };
  }, [reserve, inset]);
  return side?.width ?? null;
}

/** The quick view's tree colour — the same rgba the agenda editor's uses. */
const TREE_LINE = "rgba(0,32,69,0.12)";

function OutlineSection({
  entityKey,
  number,
  title,
  active,
  onClick,
}: {
  entityKey: string;
  number: string;
  title: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-outline-entity={entityKey}
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full select-none items-center gap-2 rounded-lg px-2 pb-1.5 pt-3 text-left transition-colors",
        active ? "bg-[var(--surface)]" : "hover:bg-[var(--surface)]",
      )}
    >
      <span
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-[0.9375rem] font-medium leading-[0] text-primary-foreground"
        aria-hidden="true"
      >
        <span className="leading-none translate-x-[0.5px]">{number}</span>
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[1rem] font-medium",
          active ? "text-primary-900" : "text-text-secondary",
        )}
      >
        {title}
      </span>
    </button>
  );
}

function OutlineItem({
  entityKey,
  letter,
  title,
  active,
  onClick,
}: {
  entityKey: string;
  letter: string;
  title: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-outline-entity={entityKey}
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn(
        "relative flex w-full items-start gap-2 rounded-r-lg py-1.5 pr-2 pl-3.5 text-left text-[1rem] leading-snug transition-colors",
        active
          ? "bg-[var(--surface)] text-primary-900 shadow-[var(--shadow-sm)]"
          : "text-text-secondary hover:bg-[var(--surface)]",
      )}
    >
      {/* Horizontal tree connector into the vertical bar */}
      <span
        className="absolute left-0 top-1/2 h-[1.5px] w-2.5 -translate-y-1/2"
        style={{ background: TREE_LINE }}
        aria-hidden="true"
      />
      {/* The period hangs outside the centred letter, as in the quick view. */}
      <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-[1rem] leading-none text-text-muted">
        <span className="relative">
          {letter}
          <span className="absolute left-full">.</span>
        </span>
      </span>
      <span className="min-w-0 flex-1 break-words">{title}</span>
    </button>
  );
}
