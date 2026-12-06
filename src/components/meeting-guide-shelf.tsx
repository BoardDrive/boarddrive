"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Play, Route } from "lucide-react";
import { CollapseChevronButton } from "@/components/collapse-chevron-button";
import { Badge } from "@/components/ui/badge";
import {
  EdgeTab,
  RAIL_SHEET_CLASS,
  RAIL_SHEET_FRAME_CLASS,
  RAIL_SHEET_HEADER_CLASS,
  SideRail,
} from "@/components/edge-tab";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/role-context";
import { useLeftDock } from "@/lib/left-dock-context";
import { useLeftDockPush } from "@/lib/use-left-dock-push";
import { useNavRoom } from "@/lib/use-nav-room";
import { REVIEW_PANEL_WIDTH, leftDockContentWidth } from "@/lib/ai-review-context";
import { useHelp, spotlightTarget } from "@/lib/help-context";
import { useCommandPanel } from "@/lib/command-context";
import { useMeetingGuide } from "@/lib/meeting-guide-context";
import {
  EMPTY_GUIDE_SNAPSHOT,
  GUIDE_STEPS,
  completedSteps,
  stepHref,
  type GuideStep,
  type GuideStepId,
  type MeetingGuideSnapshot,
} from "@/lib/meeting-guide/steps";

/** The same width as the agenda and review sheets, so the rail's sheets match. */
export const MEETING_GUIDE_WIDTH = REVIEW_PANEL_WIDTH;

/** How long a freshly navigated page gets to mount its data-tour anchors. */
const LAND_DELAY_MS = 700;
/** How long the dock takes to release when the shelf closes first. */
const FOLD_DELAY_MS = 320;

type Point = { x: number; y: number };

type PendingShow = { href: string; target: string; openTrigger?: string; origin: Point; stepId: GuideStepId };

/**
 * "Show me" clicks, per person, per meeting, per browser — see doneWhenShown.
 * Per meeting so the next meeting starts with those steps unchecked.
 */
const shownKey = (userId: string, meetingId: string) =>
  `bd-meeting-guide-shown:${userId}:${meetingId}`;

function readShown(userId: string, meetingId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(shownKey(userId, meetingId));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function writeShown(userId: string, meetingId: string, shown: Set<string>) {
  try {
    window.localStorage.setItem(shownKey(userId, meetingId), JSON.stringify([...shown]));
  } catch {
    // Storage blocked: the check mark lasts for this visit only.
  }
}

/** Same visible-copy rule as the spotlight's own lookup. */
function targetOnScreen(target: string): boolean {
  for (const el of document.querySelectorAll(`[data-tour="${target}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
}

/**
 * Controls that stand in for each other. "Add Item" above the agenda is drawn
 * only on Pro; every plan has the dashed "+ Add Item" inside a section.
 */
const TARGET_FALLBACKS: Record<string, string> = {
  "edit-add-item": "edit-section-add-item",
};

/** The target to ring: the step's own when it is drawn, else its stand-in. */
function resolveTarget(target: string): string {
  if (targetOnScreen(target)) return target;
  const fallback = TARGET_FALLBACKS[target];
  return fallback && targetOnScreen(fallback) ? fallback : target;
}

function shortDate(date: string | null): string | null {
  if (!date) return null;
  return new Date(date + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * The Meeting Guide: a checklist for the meeting on screen, from its details to
 * its filed minutes. Drawn only on the pages that work on one meeting (see
 * meeting-guide-mount.tsx). Its button sits at the foot of the side-panel rail
 * (edge-tab.tsx); open, the sheet joins the rail like the agenda's and the
 * review's.
 *
 * Each step's Show me flies the help spotlight's comet to the control
 * (spotlightTarget), navigating first when the control is on another of the
 * meeting's pages. Steps check off from the meeting's own data
 * (GET /api/meeting-guide); see src/lib/meeting-guide/steps.ts.
 *
 * Docks where Help does: opening either one closes the other.
 */
export default function MeetingGuideShelf({
  demo = false,
  meetingId,
  prefix,
}: {
  demo?: boolean;
  meetingId: string;
  prefix: string;
}) {
  const { open, openGuide, closeGuide } = useMeetingGuide();
  const { user, role, isProEnabled } = useRole();
  const isSuperuser = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
  const pathname = usePathname();
  const router = useRouter();
  const userId = user?.id ?? "anon";

  const { open: helpOpen, closePanel: closeHelp } = useHelp();
  const { open: commandOpen, closePanel: closeCommand } = useCommandPanel();

  // Help and Do It For Me take the same dock slot. Whichever opened last wins.
  const otherOpen = helpOpen || commandOpen;
  const prevOtherOpen = useRef(otherOpen);
  useEffect(() => {
    if (otherOpen && !prevOtherOpen.current && open) closeGuide();
    prevOtherOpen.current = otherOpen;
  }, [otherOpen, open, closeGuide]);
  const prevOpen = useRef(open);
  useEffect(() => {
    if (open && !prevOpen.current) {
      closeHelp();
      closeCommand();
    }
    prevOpen.current = open;
  }, [open, closeHelp, closeCommand]);

  // Open: the sheet docks beside the rail. Closed it claims nothing — the rail
  // is the nav's, and reserves its own room.
  const { setDockOpen } = useLeftDock();
  const dockClaim = leftDockContentWidth(MEETING_GUIDE_WIDTH);
  const pushing = useLeftDockPush(dockClaim, open, { pushWithoutColumn: true });
  const collapseNav = useNavRoom(dockClaim, open);
  useEffect(() => {
    if (open) {
      setDockOpen("meeting-guide", true, pushing ? dockClaim : 0, {
        collapseNav,
        overlay: !pushing,
      });
    }
    return () => setDockOpen("meeting-guide", false);
  }, [open, pushing, collapseNav, setDockOpen, dockClaim]);

  // The path without the tenant prefix: usePathname may or may not carry it
  // depending on how the proxy rewrite reached this render.
  const stripPrefix = useCallback(
    (path: string) =>
      prefix && (path === prefix || path.startsWith(`${prefix}/`))
        ? path.slice(prefix.length) || "/"
        : path,
    [prefix]
  );
  const localPath = stripPrefix(pathname);

  const [snapshot, setSnapshot] = useState<MeetingGuideSnapshot>(EMPTY_GUIDE_SNAPSHOT);

  // Re-read on every page change and whenever the shelf opens: that is when
  // the work a step watches for has just been done.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch(`${prefix}/api/meeting-guide?meetingId=${encodeURIComponent(meetingId)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { data?: MeetingGuideSnapshot } | null) => {
        if (body?.data) setSnapshot(body.data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, meetingId, prefix, localPath]);

  // Read straight from storage whenever the meeting changes; bumped on write.
  const [shownVersion, setShownVersion] = useState(0);
  const shown = useMemo(
    () => readShown(userId, meetingId),
    // shownVersion is the write signal; the storage read is the value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId, meetingId, shownVersion]
  );

  // Until the snapshot for THIS meeting lands, nothing is checked rather than
  // the last meeting's checks.
  const current = snapshot.meetingId === meetingId ? snapshot : EMPTY_GUIDE_SNAPSHOT;
  const done = useMemo(() => completedSteps(current, shown), [current, shown]);
  const nextStep = GUIDE_STEPS.find((s) => !done.has(s.id)) ?? null;
  const dateLabel = shortDate(current.meetingDate);

  // A short line under a step's title, when Show me could not point at
  // anything (a Pro control this plan does not draw, an item that does not
  // exist yet).
  const [notes, setNotes] = useState<Partial<Record<GuideStepId, string>>>({});
  const setNote = (id: GuideStepId, note: string | null) =>
    setNotes((prev) => {
      const next = { ...prev };
      if (note) next[id] = note;
      else delete next[id];
      return next;
    });

  // The step a Show me last rang, so a "target never appeared" answer from
  // the spotlight (a Tools row this district doesn't draw) lands on it.
  const lastFiredRef = useRef<{ stepId: GuideStepId; target: string } | null>(null);

  const fire = useCallback(
    (show: Omit<PendingShow, "href">) => {
      const step = GUIDE_STEPS.find((s) => s.id === show.stepId);
      const target = show.openTrigger ? show.target : resolveTarget(show.target);
      if (!targetOnScreen(show.openTrigger ?? target)) {
        // Nothing to point at, so the shelf is the answer: bring it back if
        // this Show me closed it, and say why under the step.
        openGuide();
        setNote(
          show.stepId,
          step?.pro && !isProEnabled
            ? "Part of the paid plan, not on your plan."
            : step?.superuserOnly && !isSuperuser
              ? "Only a superuser can do this step."
              : "Not on screen yet. Try again."
        );
        return;
      }
      setNote(show.stepId, null);
      lastFiredRef.current = { stepId: show.stepId, target };
      spotlightTarget(target, { origin: show.origin, openTrigger: show.openTrigger });
    },
    [isProEnabled, isSuperuser, openGuide]
  );

  // The trigger was on screen but the control behind it never appeared —
  // e.g. AI summaries or the podcast when the district has them switched off
  // (or not granted). Without this the ring just vanished with no reason.
  useEffect(() => {
    const onMissing = (e: Event) => {
      const missing = (e as CustomEvent<{ target?: string }>).detail?.target;
      const last = lastFiredRef.current;
      if (!last || last.target !== missing) return;
      lastFiredRef.current = null;
      const step = GUIDE_STEPS.find((s) => s.id === last.stepId);
      openGuide();
      setNote(
        last.stepId,
        step?.pro && !isProEnabled
          ? "Part of the paid plan, not on your plan."
          : (step?.missingNote ?? "Not turned on for your district.")
      );
    };
    window.addEventListener("help-spotlight-missing", onMissing);
    return () => window.removeEventListener("help-spotlight-missing", onMissing);
  }, [isProEnabled, openGuide]);

  // Cross-page Show me: fire once the router lands, the same handshake the
  // help panel uses. The shelf stays mounted across the meeting's pages.
  const pendingRef = useRef<PendingShow | null>(null);
  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending || localPath !== stripPrefix(pending.href)) return;
    pendingRef.current = null;
    const t = setTimeout(() => fire(pending), LAND_DELAY_MS);
    return () => clearTimeout(t);
  }, [localPath, stripPrefix, fire]);

  const showMe = (step: GuideStep, e: MouseEvent) => {
    const origin = { x: e.clientX, y: e.clientY };

    if (!shown.has(step.id)) {
      writeShown(userId, meetingId, new Set(shown).add(step.id));
      setShownVersion((v) => v + 1);
    }

    const snap = { ...current, meetingId };
    let href = stepHref(step, snap, prefix, { demo });
    let target = step.target;
    let openTrigger = step.openTrigger;
    if (!href && step.page === "item") {
      // Item steps happen inside an item. Before there is one, point at the
      // button that makes one.
      href = `${prefix}/meetings/${meetingId}/edit`;
      target = "edit-add-item";
      openTrigger = undefined;
      setNote(step.id, "Add an item first.");
    } else {
      setNote(step.id, null);
    }
    if (!href) return;

    // Close to the tab when the shelf would sit on top of the control: the
    // Quality Review and AI Minutes tabs hide while any left sheet is docked,
    // and below `md` the shelf covers the whole page.
    const fold = !!step.minimizeShelf || window.innerWidth < 768;
    if (fold && open) closeGuide();

    const show: PendingShow = { href, target, openTrigger, origin, stepId: step.id };
    if (localPath === stripPrefix(href)) {
      setTimeout(() => fire(show), fold ? FOLD_DELAY_MS : 0);
      return;
    }
    pendingRef.current = show;
    router.push(href);
  };

  // The minutes editor gives this corner of the rail to its meeting player
  // (minutes-drawers.tsx). The shelf stays mounted there all the same, so a
  // "Show me" that lands on that page still finds its target.
  const tabHidden = /^\/meetings\/[^/]+\/minutes-review\/?$/.test(localPath);

  const tab = (
    <EdgeTab
      label="Guide"
      icon={Route}
      open={open}
      onClick={open ? closeGuide : openGuide}
      ariaLabel={open ? "Close meeting guide" : "Open meeting guide"}
      tourTarget="meeting-guide-tab"
    />
  );

  return (
    <>
      {/* The Guide button, at the foot of the side-panel rail while every other
          button stays at the top: `order-last` puts it after them whichever
          mounted first (the others would otherwise follow the `mt-auto` down
          to the bottom). Below `md`
          there is no rail, so it is a small button instead. */}
      {!tabHidden && (
        <SideRail id="meeting-guide" className="order-last mt-auto">
          {tab}
        </SideRail>
      )}
      {!open && !otherOpen && !tabHidden && (
        <>
          <button
            type="button"
            onClick={openGuide}
            aria-label="Open meeting guide"
            className="fixed bottom-4 left-4 z-40 inline-flex items-center gap-2 rounded-full border border-border-light bg-card px-3.5 py-2 text-sm font-semibold text-card-foreground shadow-[var(--shadow-sm)] md:hidden"
          >
            <Route className="size-4 text-primary" strokeWidth={1.75} />
            Guide
          </button>
        </>
      )}

      {/* Open: the same shell as the other rail sheets — flush on the rail,
          level with its top button. */}
      <div
        className="pointer-events-none fixed inset-x-0 top-[calc(3.5rem+var(--banner-offset,0px))] bottom-0 z-30 flex md:inset-x-auto md:overflow-hidden md:top-[var(--banner-offset,0px)] md:left-[var(--panel-dock-left,var(--sidebar-width,4rem))] md:pb-4 md:pl-0 md:pt-[43px]"
        aria-hidden={!open}
      >
        <AnimatePresence>
          {open && (
            <motion.div
              key="meeting-guide"
              initial={{ x: -MEETING_GUIDE_WIDTH }}
              animate={{ x: 0 }}
              exit={{ x: -MEETING_GUIDE_WIDTH }}
              transition={{ type: "tween", duration: 0.22, ease: "easeOut" }}
              style={{ "--guide-width": `${MEETING_GUIDE_WIDTH}px` } as CSSProperties}
              className={cn(
                "pointer-events-auto relative flex h-full w-full md:w-[var(--guide-width)]",
                RAIL_SHEET_FRAME_CLASS
              )}
            >
              <aside
                role="complementary"
                aria-label="Meeting guide"
                className={cn("flex h-full w-full flex-col", RAIL_SHEET_CLASS)}
              >
                <header className={RAIL_SHEET_HEADER_CLASS}>
                  <div className="flex w-full items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Route className="size-5" strokeWidth={1.75} />
                    </span>
                    <h2 className="min-w-0 flex-1 truncate text-base font-semibold leading-tight text-card-foreground">
                      Meeting guide
                      {dateLabel && (
                        <span className="font-normal text-muted-foreground"> · {dateLabel}</span>
                      )}
                    </h2>
                    <CollapseChevronButton onClick={closeGuide} label="Close meeting guide" />
                  </div>
                </header>

                <ol className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
                  {GUIDE_STEPS.map((step, index) => {
                    const isDone = done.has(step.id);
                    const isNext = nextStep?.id === step.id;
                    const note = notes[step.id];
                    return (
                      <li key={step.id} className="flex items-center gap-3 rounded-lg px-2 py-2">
                        <span
                          className={cn(
                            "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors",
                            isDone
                              ? "border-transparent bg-primary text-primary-foreground"
                              : isNext
                                ? "border-primary text-primary"
                                : "border-border text-muted-foreground"
                          )}
                          aria-label={isDone ? `Step ${index + 1}, done` : `Step ${index + 1}`}
                        >
                          {isDone ? <Check className="size-4" strokeWidth={2.5} /> : index + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block text-sm leading-snug",
                              isDone
                                ? "text-muted-foreground line-through decoration-muted-foreground/60"
                                : "text-card-foreground",
                              isNext && "font-medium"
                            )}
                          >
                            {step.title}
                          </span>
                          {note && <span className="mt-0.5 block text-xs text-muted-foreground">{note}</span>}
                        </span>
                        {step.pro && (
                          <Badge variant="info" className="shrink-0">
                            Paid plan
                          </Badge>
                        )}
                        <button
                          type="button"
                          onClick={(e) => showMe(step, e)}
                          aria-label={`Show me: ${step.title}`}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-muted/50 px-3.5 py-2 text-sm font-semibold text-muted-foreground/60 transition-colors hover:bg-accent-600 hover:text-white"
                        >
                          <Play className="size-3.5" strokeWidth={2} />
                          Show me
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </aside>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
