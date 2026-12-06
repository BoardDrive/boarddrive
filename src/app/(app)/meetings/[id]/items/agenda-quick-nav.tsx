"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { ListOrdered, Lock, Plus, ShieldCheck } from "lucide-react";
import { CollapseChevronButton } from "@/components/collapse-chevron-button";

import {
  REVIEW_PANEL_WIDTH,
  LEFT_DOCK_SHELL_PAD,
  leftDockContentWidth,
  useAiReviewContext,
} from "@/lib/ai-review-context";
import {
  EdgeTab,
  RAIL_SHEET_CLASS,
  RAIL_SHEET_FRAME_CLASS,
  RAIL_SHEET_HEADER_CLASS,
  SideRail,
} from "@/components/edge-tab";
import { useReviewFindingCount } from "@/lib/use-review-finding-count";
import { loadQualityReviewPanel, getQualityReviewPanelSync } from "@/components/quality-review-loader";
import { useLeftDock } from "@/lib/left-dock-context";
import { useLeftDockPush } from "@/lib/use-left-dock-push";
import { useNavRoom } from "@/lib/use-nav-room";
import { splitTitle, toAlpha } from "@/lib/agenda-titles";
import { markAddItemSection, markFocusSection } from "@/lib/add-item-handoff";
import { useMeetingGuide } from "@/lib/meeting-guide-context";
import { useItemEditWarmup } from "@/lib/use-item-edit-prefetch";
import { cn } from "@/lib/utils";
import { useQuickNav } from "./quick-nav-context";
import { useProEnabledFor } from "@/lib/public-config";

/**
 * A drawer on the item editor listing every section and item in the meeting.
 *
 * Purely navigational, and deliberately so: sections are headings rather than
 * targets, items are the only thing you can click, and there is no add, no
 * reorder, no rename, no toggle. It carries titles and a private-section lock
 * on the heading row only — closed-session sections are easy to miss when you
 * are jumping between items — not per-item status dots.
 *
 * It exists to replace "prev, prev, prev" with one click, nothing more, which
 * is why the item editor behind it is completely untouched.
 *
 * It pushes the page across rather than floating over it, so the editor is
 * never partly hidden behind it — you can read the item you are on and the
 * list of where to go next at the same time. The nav keeps its labels: this is
 * navigation itself, and collapsing one navigation to show another would be
 * silly.
 *
 * The list costs nothing to produce: `page.tsx` already loads the whole meeting
 * to work out which items are previous and next.
 */

/**
 * The same width as the AI quality review panel, imported rather than
 * repeated: the two are the district's two left drawers, and a reader moving
 * between them should not see the page resize underneath. If that panel's
 * width changes, this follows it.
 */
const PANEL_WIDTH = REVIEW_PANEL_WIDTH;
/** Remembered for the tab, so clicking through five items is five clicks. */
const OPEN_KEY = "bd-quick-nav-open";

/** How long the pointer must rest on a row before it is worth prefetching. */
const WARM_DWELL_MS = 90;

// EDGE_TAB_TOP_PX (imported above from ai-review-context) used to be derived
// per page instead: top-aligned with the item editor's own heading row on
// /items/..., and a separately tuned fallback offset from the content column
// on /edit (which has no such heading row). The two were hand-tuned to land
// on the same height, which is exactly the kind of thing that drifts out of
// sync the next time either page's header chrome changes. Anchoring to the
// drawer's own header row — the one element common to every page this
// component mounts on, and shared with the AI review drawer — makes "the
// same height everywhere" true by construction instead of by coincidence.

/** How long the drawer takes to slide, when it slides at all. */
const SLIDE_S = 0.28;
/** Shared with the rail button's white (edge-tab.tsx) so the two move as one. */
const SLIDE_EASE = [0.22, 1, 0.36, 1] as const;

/**
 * How far the drawer slides to be closed. Its own width is not enough: the
 * shell it sits in is inset by LEFT_DOCK_SHELL_PAD, so sliding only the width
 * left the edge tabs riding it that far short of the sidebar, where the idle
 * tabs then jumped the rest of the way.
 */
const CLOSED_X = PANEL_WIDTH + LEFT_DOCK_SHELL_PAD;

const DRAWER_VARIANTS = {
  // Opacity stays off the wrapper on purpose: the edge tabs ride on this
  // same element, and fading them while they slide makes the unit look like
  // two things again. A swap still vanishes instantly via duration 0.
  hidden: { x: -CLOSED_X },
  visible: {
    x: 0,
    transition: { type: "tween" as const, duration: SLIDE_S, ease: SLIDE_EASE },
  },
  // `swap` arrives from AnimatePresence's `custom`. A drawer being traded for
  // the other one just stops being there; only a real close slides out.
  exit: (swap: boolean) =>
    swap
      ? { transition: { duration: 0 } }
      : {
          x: -CLOSED_X,
          transition: { type: "tween" as const, duration: SLIDE_S, ease: SLIDE_EASE },
        },
};

/** Both edge tabs, so the second can never drift from the first.
 *
 * `writing-mode: vertical-rl` is on the button itself so the chevron and the
 * label share one vertical line — a longer tab — rather than sitting as two
 * side-by-side columns. */
export interface QuickNavSection {
  id: string;
  /**
   * Whether this user may add an item to this section, decided by the server
   * from the publish freeze and the create-item permission. The API enforces
   * both anyway; this only decides whether the + is drawn, so a button is
   * never offered and then refused.
   */
  canAddItem: boolean;
  isPrivate?: boolean;
  title: string;
  items: { id: string; title: string }[];
}

export default function AgendaQuickNav({
  sections,
  currentItemId,
  meetingId,
  meetingDate,
  prefix,
  qualityReviewAvailable,
  onBeforeNavigate,
}: {
  sections: QuickNavSection[];
  currentItemId: string | null;
  meetingId: string;
  meetingDate: string;
  /** Tenant slug prefix, "" on a single-tenant deployment. */
  prefix: string;
  /**
   * A quality review exists for this meeting and this user may read it —
   * decided by the server, which knows the capability, the role and whether a
   * review row is there. False means no second tab, not a disabled one.
   */
  qualityReviewAvailable: boolean;
  /**
   * Flush whatever the editor's autosave is still holding before we leave.
   * The editor saves a second after you stop typing, so a quick click here
   * could otherwise outrun it — the same reason the ✕ button awaits it.
   */
  onBeforeNavigate: () => Promise<void>;
}) {
  const router = useRouter();
  const { setDockOpen, quickPanelsSuppressed } = useLeftDock();
  const { closeGuide } = useMeetingGuide();

  // Seeded straight from storage: this component is imported with
  // `ssr: false`, so there is no server markup for a client-only value to
  // disagree with, and reading it here means an already-open drawer paints
  // open instead of flashing shut for a frame.
  const [open, setOpen] = useState(() => {
    try {
      return sessionStorage.getItem(OPEN_KEY) === "1";
    } catch {
      // Private mode, or storage disabled — the drawer just starts closed.
      return false;
    }
  });
  const currentRef = useRef<HTMLAnchorElement | null>(null);

  // Warm an item the way the agenda editor's rows do: route payload,
  // /edit-data JSON, and the skeleton chunk, so a click hydrates the editor on
  // its first paint instead of showing the loading state.
  const warm = useItemEditWarmup(prefix);
  // ...but only once the pointer settles. Rows here are ~28px apart, so
  // reaching the bottom of a twelve-item agenda drags the pointer across every
  // row above it — firing a real database-backed request for each one. A short
  // dwell keeps the pass-through free and still leaves the fetch well ahead of
  // the click; pointerdown warms unconditionally as the backstop for a fast
  // click and for touch, which never hovers at all.
  const dwellRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelWarm = useCallback(() => {
    if (dwellRef.current) clearTimeout(dwellRef.current);
    dwellRef.current = null;
  }, []);
  const scheduleWarm = useCallback(
    (itemId: string) => {
      cancelWarm();
      dwellRef.current = setTimeout(() => warm(meetingId, itemId), WARM_DWELL_MS);
    },
    [cancelWarm, warm, meetingId],
  );
  useEffect(() => cancelWarm, [cancelWarm]);

  const quickNav = useQuickNav();
  // The section whose + was clicked while we flush and navigate to the
  // wizard. Cleared as soon as the meeting editor takes over (in place or
  // after the route change), or on error.
  const [pendingSectionId, setPendingSectionId] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const busySectionId = pendingSectionId;

  const addItem = async (section: QuickNavSection) => {
    if (busySectionId) return;
    setPendingSectionId(section.id);
    setAddError(null);
    try {
      // Same order as clicking an item: whatever the editor is still holding
      // is written before we leave it — or before the wizard covers it.
      await onBeforeNavigate();
      // On the agenda page the meeting builder handles this in place (the
      // add-item wizard). From an item editor, stash the section and go to /edit.
      if (quickNav?.requestAddItem(section.id)) {
        setPendingSectionId(null);
        return;
      }
      markAddItemSection(meetingId, section.id);
      router.push(`${prefix}/meetings/${meetingId}/edit`);
      setPendingSectionId(null);
    } catch (err) {
      setPendingSectionId(null);
      setAddError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't open the add-item wizard. Try again.",
      );
    }
  };

  const setOpenRemembered = useCallback((next: boolean) => {
    setOpen(next);
    try {
      sessionStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // Non-fatal: the drawer still opens, it just won't be remembered.
    }
  }, []);

  // The quality review is the other left drawer. Opening it from here is the
  // whole point of the second tab, and closing it on the way back is what
  // stops both docking at once and stacking their widths.
  const {
    panel: reviewPanel,
    openPanel,
    closePanel,
    closePanelAnimated,
    primePanel,
    panelPrimed,
  } = useAiReviewContext();
  const reviewOpen = reviewPanel != null;

  /**
   * The count on the AI Review tab: findings the district has not yet marked
   * seen. Read here rather than lifted out of the review panel, because the
   * panel is not mounted until its drawer has been opened and the point of
   * the pill is to say there is something in there first. Re-read whenever
   * the drawer closes, which is when an acknowledgement has just happened.
   */
  const { count: reviewFindings, refresh: refreshReviewCount } =
    useReviewFindingCount({
      meetingId,
      prefix,
      endpoint: "feedback",
      enabled: qualityReviewAvailable,
    });
  const wasReviewOpen = useRef(reviewOpen);
  useEffect(() => {
    if (wasReviewOpen.current && !reviewOpen) refreshReviewCount();
    wasReviewOpen.current = reviewOpen;
  }, [reviewOpen, refreshReviewCount]);

  /**
   * This open or close is one half of a swap between the two drawers, so it
   * skips its animation. Sliding one out and the other in makes a single
   * movement look like two, and the pair are the same width in the same place
   * — there is nothing for the eye to follow anyway.
   *
   * Opening or closing a drawer on its own still animates, which is where the
   * slide is worth having: something arrived, or something left.
   */
  const [swapping, setSwapping] = useState(false);

  /**
   * The rail always shows Quality Review, so its place never moves. Where the
   * review is not available to this person, the button opens this drawer with
   * a note saying why, in place of the outline.
   */
  const [reviewNotice, setReviewNotice] = useState(false);
  // Quality Review is in FREE's trial on the released meeting.
  const isProEnabled = useProEnabledFor(meetingId);

  const showAgenda = useCallback(() => {
    setSwapping(reviewOpen);
    setReviewNotice(false);
    if (reviewOpen) closePanel();
    setOpenRemembered(true);
  }, [reviewOpen, closePanel, setOpenRemembered]);

  const showReviewNotice = useCallback(() => {
    setReviewNotice(true);
    setOpenRemembered(true);
  }, [setOpenRemembered]);

  const showReview = useCallback(() => {
    setSwapping(open);
    openPanel(meetingId, prefix, null, { instant: open });
    // Agenda stays up until the layout effect below confirms the review can
    // paint — otherwise a click before the chunk is primed undocks into empty.
  }, [open, openPanel, meetingId, prefix]);

  /**
   * Drop the agenda drawer in the same frame the review is ready to show.
   * `useLayoutEffect` runs after DOM mutations and before paint, so the user
   * never sees both drawers — and never sees neither.
   */
  useLayoutEffect(() => {
    if (!reviewOpen || !open) return;
    if (!getQualityReviewPanelSync()) return;
    setOpenRemembered(false);
  }, [reviewOpen, open, panelPrimed, setOpenRemembered]);

  const closeReview = useCallback(() => {
    setSwapping(false);
    closePanelAnimated();
  }, [closePanelAnimated]);

  /**
   * Pull the review panel's chunk down and keep the panel component mounted
   * before it is asked for.
   *
   * Loading the chunk alone was not enough: `QualityReviewMount` still
   * returned null until `panel` was set, so the first Agenda → AI Review
   * click mounted `dynamic()` mid-swap. Measured: agenda left at 74ms, review
   * arrived at 369ms, and in between nothing was docked — the panel then
   * appeared at the dock fallback before snapping into place. Priming mounts
   * the panel (idle, `panel == null`) as soon as the chunk resolves so a swap
   * is only a state update.
   *
   * Warmed as soon as the tab that opens it exists, which is already narrow:
   * this district has the capability and this user has the role.
   */
  const warmReviewPanel = useCallback(() => {
    void loadQualityReviewPanel().then(() => primePanel());
  }, [primePanel]);

  useEffect(() => {
    if (!qualityReviewAvailable) return;
    warmReviewPanel();
  }, [qualityReviewAvailable, warmReviewPanel]);

  /** The ✕ — a plain close, so it slides out as it always did. */
  const closeDrawer = useCallback(() => {
    setSwapping(false);
    setOpenRemembered(false);
  }, [setOpenRemembered]);

  // Register with the dock. A pushing panel's width joins `--sidebar-width`,
  // which is what `#main-content` takes its margin from, so the editor slides
  // across; width 0 leaves the page exactly where it was and the drawer simply
  // occupies margin nobody was using. That margin already has a 0.3s
  // transition in globals.css, so a push animates with the drawer.
  //
  // Claim includes the shell's right padding, which sits past the panel box
  // into the page. The rail of panel buttons is the nav's (SideRail), so the
  // nav reserves it, not this.
  // Give up the nav's labels only when the window cannot hold nav, drawer and
  // a usable page at once — the same question the quality review now asks, so
  // toggling between the two never moves the nav on its own.
  const dockClaim = leftDockContentWidth(PANEL_WIDTH);
  const pushing = useLeftDockPush(dockClaim, open);
  const collapseNav = useNavRoom(dockClaim, open);

  // While handing off to the review panel, keep this dock entry until the
  // review's own effect registers — both run in the same flush when the
  // panel is already mounted (primed). Clearing immediately on `open=false`
  // while the review is still mounting left `--panel-dock-left` empty for a
  // paint and the content column jumped.
  useEffect(() => {
    if (open) {
      setDockOpen("agenda-quick-nav", true, pushing ? dockClaim : 0, {
        collapseNav,
        overlay: !pushing,
      });
      return () => setDockOpen("agenda-quick-nav", false);
    }
    if (reviewOpen) {
      // Review owns the dock; drop our id without a gap only after it has
      // had a chance to claim the slot (same commit when primed).
      setDockOpen("agenda-quick-nav", false);
      return;
    }
    setDockOpen("agenda-quick-nav", false);
  }, [
    open,
    pushing,
    collapseNav,
    setDockOpen,
    reviewOpen,
    dockClaim,
  ]);

  // Close on Escape, like the app's other overlays.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeDrawer]);

  // Bring the current item into view each time the drawer opens, and after a
  // navigation moves the highlight — on a long agenda it is otherwise below
  // the fold.
  useEffect(() => {
    if (!open) return;
    currentRef.current?.scrollIntoView({ block: "center" });
  }, [open, currentItemId]);

  // A section title: the agenda editor with that section open and centered.
  const goToSection = async (section: QuickNavSection) => {
    await onBeforeNavigate();
    // Below md the drawer is a sheet over the page, so it has to get out of the way.
    if (window.innerWidth < 768) closeDrawer();
    if (quickNav?.requestFocusSection(section.id)) return;
    markFocusSection(meetingId, section.id);
    router.push(`${prefix}/meetings/${meetingId}/edit`);
  };

  const go = async (itemId: string) => {
    if (itemId === currentItemId) {
      closeDrawer();
      return;
    }
    await onBeforeNavigate();
    router.push(`${prefix}/meetings/${meetingId}/items/${itemId}`);
  };

  const dateLabel = new Date(meetingDate + "T00:00:00").toLocaleDateString(
    "en-US",
    { month: "short", day: "numeric", year: "numeric" },
  );

  // A sheet the Guide (or Help) is covering is not showing, so its button reads
  // closed and a click brings it back — and takes the Guide out of the way.
  const agendaShowing = open && !reviewNotice && !quickPanelsSuppressed;
  const reviewShowing = reviewOpen && !quickPanelsSuppressed;
  const noticeShowing = open && reviewNotice && !quickPanelsSuppressed;

  const tabRail = (
    <>
      <EdgeTab
        label="Agenda"
        tourTarget="agenda-quick-tab"
        icon={ListOrdered}
        open={agendaShowing}
        onClick={() => {
          closeGuide();
          if (agendaShowing) closeDrawer();
          else showAgenda();
        }}
        ariaLabel={agendaShowing ? "Close power user quick view" : "Open power user quick view"}
      />

      {qualityReviewAvailable ? (
        <EdgeTab
          label="Quality Review"
          tourTarget="quality-review-tab"
          icon={ShieldCheck}
          open={reviewShowing}
          onClick={() => {
            closeGuide();
            if (reviewShowing) closeReview();
            else showReview();
          }}
          ariaLabel={reviewShowing ? "Close Quality Review" : "Open Quality Review"}
          onPointerEnter={warmReviewPanel}
          onPointerDown={warmReviewPanel}
          onFocus={warmReviewPanel}
          badge={reviewFindings}
        />
      ) : (
        <EdgeTab
          label="Quality Review"
          icon={ShieldCheck}
          tourTarget="quality-review-tab"
          open={noticeShowing}
          onClick={() => {
            closeGuide();
            if (noticeShowing) closeDrawer();
            else showReviewNotice();
          }}
          ariaLabel="Quality Review"
        />
      )}
    </>
  );

  return (
    <>
      {/* The buttons live in the nav's side-panel rail, beside the sidebar,
          whichever drawer is out. */}
      <SideRail id="agenda-quick-nav">{tabRail}</SideRail>

      {/* Positioning shell, inert so it never eats clicks on the editor —
          the same shape the help and command panels use, except that its left
          edge sits flush on the side-panel rail so the sheet reads as grown
          out of it (16px gutter right and bottom, 43px on top: level with the
          rail tile and the page's back tile). */}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 top-[calc(3.5rem+var(--banner-offset,0px))] z-30 flex md:inset-x-auto md:overflow-hidden md:top-[var(--banner-offset,0px)] md:left-[var(--panel-dock-left,var(--sidebar-width,0px))] md:pb-4 md:pl-0 md:pt-[43px]"
        aria-hidden={!open || quickPanelsSuppressed}
      >
        {/* `custom` is how the exiting drawer learns it is being swapped out
            rather than closed. A motion element keeps the props it was last
            rendered with while it exits, and the swap flag is set in the same
            batch that removes it — so the element itself always carries the
            stale value. AnimatePresence reads `custom` at exit time instead,
            which is the one path that sees the new one. */}
        <AnimatePresence custom={swapping}>
          {open && !quickPanelsSuppressed && (
            <motion.div
              key="agenda-quick-nav"
              // `initial={false}` means "start where you are animating to" —
              // the drawer paints in place instead of sliding, which is what a
              // swap wants. Entry can read `swapping` directly: the element is
              // created by the same render that sets it. Exit cannot, hence
              // the variant driven by AnimatePresence's `custom`.
              custom={swapping}
              variants={DRAWER_VARIANTS}
              initial={swapping ? false : "hidden"}
              animate="visible"
              exit="exit"
              // Full width below `md`, where it is a sheet over the whole
              // page; the shared width only applies from `md` up.
              // Overflow stays off this wrapper on purpose: the edge tabs sit
              // at `left-full`, and clipping here would swallow them for the
              // whole slide — which is how the drawer used to open alone.
              style={{ "--qn-width": `${PANEL_WIDTH}px` } as CSSProperties}
              className={cn(
                "pointer-events-auto relative flex h-full w-full md:w-[var(--qn-width)]",
                RAIL_SHEET_FRAME_CLASS,
              )}
            >
              <aside
                role="navigation"
                aria-label="Power user quick view"
                className={cn("flex h-full w-full flex-col", RAIL_SHEET_CLASS)}
              >
              <div className={RAIL_SHEET_HEADER_CLASS}>
                <div
                  className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold tracking-tight text-primary-900"
                  style={{ fontFamily: "var(--font-display)" }}
                >
                  {reviewNotice ? "Quality Review" : `Agenda: ${dateLabel}`}
                </div>
                <CollapseChevronButton
                  onClick={closeDrawer}
                  label={reviewNotice ? "Close Quality Review" : `Close Agenda: ${dateLabel}`}
                />
              </div>

              {reviewNotice ? (
                <div className="flex flex-col gap-3 px-5 py-4 text-base text-text-muted">
                  <p>
                    Quality Review reads the whole agenda for missing motions, typos, unclear
                    wording and attachments that don&apos;t match their items.
                  </p>
                  <p>
                    {isProEnabled
                      ? "It isn't turned on for you. A district superuser can turn it on in Settings › AI Tools."
                      : "It's part of the paid plan, so it isn't available on your district's current plan."}
                  </p>
                </div>
              ) : (
              <>
              {/* Adding is the only thing in here that can fail, and the app
                  has no toast — so it says so in place, under the header
                  where it is visible whatever the list is scrolled to. */}
              {addError && (
                <p
                  role="alert"
                  className="border-b border-border-light px-5 py-2 text-[0.8125rem] leading-snug"
                  style={{ color: "var(--danger)", background: "var(--private-bg-soft)" }}
                >
                  {addError}
                </p>
              )}

              <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
                {sections.map((section, sectionIndex) => (
                  <div
                    key={section.id}
                    className={cn(
                      sectionIndex > 0 && "mt-3",
                      section.isPrivate && "overflow-hidden rounded-lg pb-1.5 shadow-md",
                    )}
                    style={section.isPrivate ? { background: "#808080" } : undefined}
                  >
                    <div className="group/section flex select-none items-center gap-2 px-2 pb-1.5 pt-3">
                      {/* Quiet outline badge — section index without competing
                          with the item list the way a filled primary chip did. */}
                      <span
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-[0.9375rem] font-medium leading-[0] text-primary-foreground"
                        aria-hidden="true"
                      >
                        <span className="leading-none translate-x-[0.5px]">
                          {sectionIndex + 1}
                        </span>
                      </span>
                      {/* Opens the agenda editor with this section expanded and
                          centered (or does it in place when already there). */}
                      <button
                        type="button"
                        onClick={() => void goToSection(section)}
                        title="Show this section on the agenda"
                        className={cn(
                          "min-w-0 flex-1 truncate rounded text-left text-[1rem] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          section.isPrivate
                            ? "text-white/95 hover:text-white focus-visible:text-white"
                            : "text-text-secondary hover:text-primary focus-visible:text-primary",
                        )}
                      >
                        {splitTitle(section.title).name || section.title}
                      </button>
                      {section.isPrivate && (
                        <span
                          className="inline-flex size-5 shrink-0 items-center justify-center rounded"
                          style={{ background: "var(--private)" }}
                          title="Private section"
                          aria-label="Private section"
                        >
                          <Lock className="size-3 text-white" strokeWidth={2.5} aria-hidden />
                        </span>
                      )}
                      {/* The one thing on a heading row you can press. Dim
                          rather than hidden: hover-only would put it out of
                          reach on a tablet, where there is no hover at all. */}
                      {section.canAddItem && (
                        <button
                          type="button"
                          onClick={() => void addItem(section)}
                          disabled={busySectionId !== null}
                          title="Add item"
                          aria-label={`Add an item to ${splitTitle(section.title).name || section.title}`}
                          className={cn(
                            "inline-flex size-5 shrink-0 items-center justify-center rounded border border-transparent transition-colors focus-visible:outline-none",
                            section.isPrivate
                              ? [
                                  "text-white/75",
                                  "hover:border-white/25 hover:bg-white/15 hover:text-white",
                                  "focus-visible:border-white/25 focus-visible:text-white",
                                  busySectionId === section.id
                                    ? "border-white/25 text-white"
                                    : "opacity-55 group-hover/section:opacity-100",
                                ]
                              : [
                                  "text-text-light",
                                  "hover:border-border-light hover:bg-[var(--surface)] hover:text-primary",
                                  "focus-visible:border-border-light focus-visible:text-primary",
                                  busySectionId === section.id
                                    ? "border-border-light text-primary"
                                    : "opacity-45 group-hover/section:opacity-100",
                                ],
                            busySectionId !== null && "cursor-default",
                          )}
                        >
                          <Plus
                            className={cn(
                              "size-3.5",
                              busySectionId === section.id && "animate-pulse",
                            )}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </div>

                    {section.items.length === 0 ? (
                      <div
                        className="mb-1 ml-5 mt-0.5"
                        style={{
                          borderLeft: section.isPrivate
                            ? "1.5px solid rgba(255,255,255,0.28)"
                            : "1.5px solid rgba(0,32,69,0.12)",
                        }}
                      >
                        <p
                          className={cn(
                            "relative py-1.5 pl-3.5 pr-2 text-[0.875rem] italic",
                            section.isPrivate ? "text-white/75" : "text-text-light/70",
                          )}
                        >
                          <span
                            className="absolute left-0 top-1/2 h-[1.5px] w-2.5 -translate-y-1/2"
                            style={{
                              background: section.isPrivate
                                ? "rgba(255,255,255,0.28)"
                                : "rgba(0,32,69,0.12)",
                            }}
                            aria-hidden="true"
                          />
                          No items
                        </p>
                      </div>
                    ) : (
                      <div
                        className="mb-1 ml-5 mt-0.5 flex flex-col gap-0.5"
                        style={{
                          borderLeft: section.isPrivate
                            ? "1.5px solid rgba(255,255,255,0.28)"
                            : "1.5px solid rgba(0,32,69,0.12)",
                        }}
                      >
                        {section.items.map((item, itemIndex) => {
                          const isCurrent = item.id === currentItemId;
                          const href = `${prefix}/meetings/${meetingId}/items/${item.id}`;
                          return (
                            <a
                              key={item.id}
                              ref={isCurrent ? currentRef : undefined}
                              href={href}
                              aria-current={isCurrent ? "page" : undefined}
                              onClick={(e) => {
                                // Left click with no modifier navigates through
                                // the router so the save flush can run first;
                                // ctrl/cmd-click stays a real link.
                                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                                e.preventDefault();
                                void go(item.id);
                              }}
                              onPointerEnter={() => scheduleWarm(item.id)}
                              onPointerLeave={cancelWarm}
                              onPointerDown={() => {
                                cancelWarm();
                                warm(meetingId, item.id);
                              }}
                              onFocus={() => warm(meetingId, item.id)}
                              className={cn(
                                "relative flex items-start gap-2 rounded-r-lg py-1.5 pr-2 pl-3.5 text-[1rem] leading-snug transition-colors",
                                isCurrent
                                  ? section.isPrivate
                                    ? "bg-white/90 font-normal text-primary-900 shadow-[var(--shadow-sm)]"
                                    : "bg-[var(--surface)] font-normal text-primary-900 shadow-[var(--shadow-sm)]"
                                  : section.isPrivate
                                    ? "font-normal text-white/90 hover:bg-white/15"
                                    : "font-normal text-text-secondary hover:bg-[var(--surface)]",
                              )}
                            >
                              {/* Horizontal tree connector into the vertical bar */}
                              <span
                                className="absolute left-0 top-1/2 h-[1.5px] w-2.5 -translate-y-1/2"
                                style={{
                                  background: section.isPrivate
                                    ? "rgba(255,255,255,0.28)"
                                    : "rgba(0,32,69,0.12)",
                                }}
                                aria-hidden="true"
                              />
                              {/* Same box height as the line so the letter sits
                                  with the title. The period hangs outside —
                                  including it in the centred string pulls the
                                  glyph left of the letter (A. is wider on the
                                  right). */}
                              <span
                                className={cn(
                                  "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-[1rem] leading-none",
                                  section.isPrivate ? "text-white/70" : "text-text-muted",
                                )}
                              >
                                <span className="relative">
                                  {toAlpha(itemIndex)}
                                  <span className="absolute left-full">.</span>
                                </span>
                              </span>
                              {/* A cleared title is stored as the bare letter ("A. "),
                                  so falling back to the raw title would print the
                                  letter twice. */}
                              <span className="min-w-0 flex-1 break-words">
                                {splitTitle(item.title).name.trim() || (
                                  <span className="italic opacity-60">Untitled item</span>
                                )}
                              </span>
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              </>
              )}
              </aside>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
