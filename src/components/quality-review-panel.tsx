"use client";

import { isHighlightField, setPendingHighlight } from "@/lib/quality-review-highlight";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Download, EyeOff, RefreshCw, Undo2, Wand2 } from "lucide-react";
import { CollapseChevronButton } from "@/components/collapse-chevron-button";
import { cn } from "@/lib/utils";
import {
  RAIL_SHEET_CLASS,
  RAIL_SHEET_FRAME_CLASS,
  RAIL_SHEET_HEADER_CLASS,
} from "@/components/edge-tab";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import RefusalLinks from "@/components/refusal-links";
import { parseReleasedMeeting, type ReleasedMeetingRef } from "@/lib/released-meeting";
import { useAiReviewContext, REVIEW_PANEL_WIDTH, leftDockContentWidth } from "@/lib/ai-review-context";
import WaitingGame2048 from "@/components/waiting-game-2048";
import HopLoader from "@/components/hop-loader";
import { useLeftDock } from "@/lib/left-dock-context";
import { useDownload } from "@/lib/use-download";
import { useLeftDockPush } from "@/lib/use-left-dock-push";
import { useNavRoom } from "@/lib/use-nav-room";
import { dispatchItemUpdatedExternally } from "@/lib/tenant-data-freshness";
import { ackKeyForFinding, resolveFindingStatus } from "@/lib/ai-review-types";
import type {
  FeedbackSeverity,
  FeedbackFinding,
  FeedbackMeetingDetails,
  FeedbackResponse,
} from "@/lib/ai-review-types";

type FindingStatus = "ignored" | "fixed" | "active";

const SEVERITY_LABEL: Record<FeedbackSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  suggestion: "Suggestion",
};

const SEVERITY_BADGE: Record<FeedbackSeverity, "danger" | "warning" | "info"> = {
  critical: "danger",
  warning: "warning",
  suggestion: "info",
};

type TabKey = FeedbackSeverity | "ignored" | "fixed";

const TAB_LABEL: Record<TabKey, string> = {
  ...SEVERITY_LABEL,
  ignored: "Ignored",
  fixed: "Fixed",
};

const TAB_ACTIVE: Record<TabKey, string> = {
  critical: "border-danger bg-danger-bg text-danger",
  warning: "border-warning bg-warning-bg text-warning",
  suggestion: "border-info bg-info-bg text-info",
  ignored: "border-text-light bg-surface-warm text-text-secondary",
  fixed: "border-success bg-success-bg text-success",
};

const TAB_ORDER: TabKey[] = ["critical", "warning", "suggestion", "ignored", "fixed"];

const SLIDE_MS = 300;

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

/**
 * Non-modal slide-out for the AI quality review. Mounted once in the root
 * layout so it stays open while the user navigates from the meeting editor
 * into individual item edit pages and back. Opened via openPanel() on the
 * AiReviewContext (editor toolbar) or by clicking a finished sidebar tile.
 */
export default function QualityReviewPanel() {
  const {
    panel,
    closePanel,
    tasks,
    startReview,
    dismiss,
    beginTileEntrance,
    openRequest,
    clearOpenRequest,
    openPanel,
    setAnimatedClose,
  } = useAiReviewContext();

  const { setDockOpen, quickPanelsSuppressed, sideRail } = useLeftDock();
  const [shown, setShown] = useState(false);
  const [data, setData] = useState<FeedbackResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set with `error` when the refusal was a plan lock, so the message can offer the upgrade.
  const [errorUpgradeUrl, setErrorUpgradeUrl] = useState<string | null>(null);
  const [errorReleased, setErrorReleased] = useState<ReleasedMeetingRef | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("critical");
  // Anchors the sticky severity/Ignored/Fixed tab row so a click can scroll
  // the panel back to it — both for switching tabs while scrolled deep into
  // a long list, and for re-clicking the tab already open.
  const tabRowRef = useRef<HTMLDivElement>(null);
  const selectTab = useCallback((tab: TabKey) => {
    setActiveTab(tab);
    tabRowRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);
  /**
   * The wait-filler game, off unless the user asks for it. Never opens on
   * its own: a district officer glancing at this panel over someone's
   * shoulder should see a review running, not a game. Reset whenever the
   * panel closes or retargets, so opting in covers one wait, not forever.
   */
  const [gameOpen, setGameOpen] = useState(false);
  /** Finding ids with an in-flight "Fix this" request — disables their button. */
  const [fixingIds, setFixingIds] = useState<Set<string>>(new Set());
  /**
   * Resolved (ignored or fixed) findings from the review that was on screen
   * when the current run started, held so the Ignored/Fixed tabs keep their
   * rows while the new review streams into the severity buckets. Keyed by
   * meeting so a run on one meeting cannot leak rows into another's panel.
   */
  const carriedAcked = useRef<{ meetingId: string; findings: FeedbackFinding[] } | null>(null);

  const meetingId = panel?.meetingId ?? null;
  const prefix = panel?.prefix ?? "";
  const { download } = useDownload();

  // Collapse the nav to its icon rail only when the window cannot hold nav,
  // panel and a usable page at once. This used to collapse unconditionally,
  // which on a wide screen took the nav's labels for room nobody needed — and
  // made toggling between this and the agenda quick view move the nav too.
  //
  // Push vs overlay is the same question the agenda drawer asks: leave the
  // page alone when the panel fits in the margin beside the centred column.
  // Dock claim includes shell padding + edge tabs so content never slides
  // under the Agenda / AI Review rail.
  const open = panel != null;
  const dockClaim = leftDockContentWidth(REVIEW_PANEL_WIDTH);
  const pushing = useLeftDockPush(dockClaim, open);
  const collapseNav = useNavRoom(dockClaim, open);
  useEffect(() => {
    setDockOpen("ai-review", open, pushing ? dockClaim : 0, {
      collapseNav,
      overlay: !pushing,
    });
    return () => setDockOpen("ai-review", false);
  }, [open, pushing, collapseNav, setDockOpen, dockClaim]);
  const activeTask = useMemo(
    () => (meetingId ? tasks.find((t) => t.meetingId === meetingId) : undefined),
    [tasks, meetingId],
  );
  const generating = activeTask?.status === "generating";
  /**
   * Findings produced by the run in progress. Not `counts.total`, which also
   * includes the resolved rows held over from the previous review — those
   * are on screen but are not something this run has found.
   */
  const streamedCount = generating ? (activeTask?.data?.content.findings.length ?? 0) : 0;

  // Sidebar tile clicked → open here with the task's cached data.
  useEffect(() => {
    if (!openRequest) return;
    openPanel(openRequest.task.meetingId, openRequest.task.prefix, openRequest.task.data);
    dismiss(openRequest.taskId);
    clearOpenRequest();
  }, [openRequest, openPanel, dismiss, clearOpenRequest]);

  // Slide in on open; load data for the targeted meeting.
  // Instant swaps set `shown` synchronously so a later animated close still
  // starts from the open position (the instant class path already skips the
  // slide on first paint).
  useEffect(() => {
    if (!panel) {
      setShown(false);
      setGameOpen(false);
      return;
    }
    let raf = 0;
    if (panel.instant) {
      setShown(true);
    } else {
      raf = requestAnimationFrame(() => setShown(true));
    }
    setError(null);
    setGameOpen(false);
    if (panel.initialData) {
      setData(panel.initialData);
      setLoading(false);
    } else {
      setData(null);
      setLoading(true);
      const controller = new AbortController();
      void (async () => {
        try {
          const res = await fetch(`${panel.prefix}/api/meetings/${panel.meetingId}/feedback`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            setErrorUpgradeUrl(typeof body.upgradeUrl === "string" ? body.upgradeUrl : null);
            setErrorReleased(parseReleasedMeeting(body.releasedMeeting));
            throw new Error(body.error ?? `Request failed (${res.status})`);
          }
          const body = await res.json();
          setData(body.data ?? null);
        } catch (err) {
          if (!controller.signal.aborted) {
            setError(err instanceof Error ? err.message : "Could not load feedback");
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      })();
      return () => {
        if (raf) cancelAnimationFrame(raf);
        controller.abort();
      };
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel?.meetingId, panel?.initialData, panel?.instant]);

  // Track a background run while the panel is open: findings stream in one at
  // a time, then the finished review replaces the provisional list.
  useEffect(() => {
    if (!activeTask || !panel) return;
    if (activeTask.status === "done") {
      setData(activeTask.data);
      setError(null);
      dismiss(activeTask.id);
    } else if (activeTask.status === "error") {
      setError(activeTask.error ?? "Could not generate feedback");
      setErrorUpgradeUrl(activeTask.upgradeUrl ?? null);
      setErrorReleased(activeTask.releasedMeeting ?? null);
      dismiss(activeTask.id);
    } else if (activeTask.data) {
      // Keep locally-toggled acks: the stream carries the acks as they were
      // when it opened, which would undo a toggle made while it runs.
      const streamed = activeTask.data;
      const carried = carriedAcked.current;
      const fresh = new Set(streamed.content.findings.map(ackKeyForFinding));
      const held =
        carried && carried.meetingId === meetingId
          ? carried.findings.filter((f) => !fresh.has(ackKeyForFinding(f)))
          : [];
      setData((prev) => ({
        ...streamed,
        acks: prev?.acks ?? streamed.acks,
        content: {
          ...streamed.content,
          findings: [...held, ...streamed.content.findings],
        },
      }));
    }
    if (activeTask.status !== "generating") carriedAcked.current = null;
  }, [activeTask, panel, dismiss, meetingId]);

  const runReview = useCallback(() => {
    if (!meetingId || generating) return;
    setError(null);
    // Acknowledgements are stored outside the generated content and survive a
    // regeneration — the upsert replaces content/model only. So the Ignored/
    // Fixed tabs are not being recomputed the way the severity buckets are,
    // and emptying them for the length of the run says otherwise. Snapshot
    // their rows here, while `data` is still the finished review; the
    // streamed partial replaces content.findings wholesale as soon as the
    // first finding lands.
    //
    // A held row the new review does not re-find falls away when the
    // server's set arrives at the end — for an ignored row that just means
    // the model stopped reporting it; for a fixed row it's the honest
    // outcome (fix confirmed) either way, and a smaller jolt than blanking
    // the tab up front.
    const acked = new Set((data?.acks ?? []).map((a) => a.key));
    carriedAcked.current = {
      meetingId,
      findings: (data?.content.findings ?? []).filter((f) => acked.has(ackKeyForFinding(f))),
    };
    // Tile entrance stays deferred while the panel is open — the panel itself
    // shows progress. Closing mid-run surfaces the sidebar tile instead.
    startReview(meetingId, prefix, { deferTileEntrance: true });
  }, [meetingId, prefix, generating, startReview, data]);

  const setResolution = useCallback(
    async (finding: FeedbackFinding, action: "ignore" | "fixed" | "restore") => {
      if (!meetingId) return;
      const key = ackKeyForFinding(finding);
      // Optimistic update; reconciled with the server response below.
      setData((prev) => {
        if (!prev) return prev;
        const without = (prev.acks ?? []).filter((a) => a.key !== key);
        return {
          ...prev,
          acks:
            action === "restore"
              ? without
              : [
                  ...without,
                  {
                    key,
                    title: finding.title,
                    severity: finding.severity,
                    acknowledgedAt: new Date().toISOString(),
                    resolution: action === "fixed" ? ("fixed" as const) : ("ignored" as const),
                  },
                ],
        };
      });
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/feedback`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, title: finding.title, severity: finding.severity, action }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        const body = await res.json();
        setData((prev) => (prev ? { ...prev, acks: body.acks ?? [] } : prev));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not update this finding's status");
      }
    },
    [meetingId, prefix],
  );

  const applyFix = useCallback(
    async (finding: FeedbackFinding) => {
      const itemId = finding.scope.itemId;
      if (!meetingId || !finding.fix || !itemId) return;
      setFixingIds((prev) => new Set(prev).add(finding.id));
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/items/${itemId}/apply-ai-fix`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ field: finding.fix.field, edits: finding.fix.edits }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        // The item's own editor may be open right now beside this panel —
        // it seeded its state from props at mount and has no way to know
        // this write happened. Tell it directly rather than leaving the
        // fix invisible until a manual reload.
        dispatchItemUpdatedExternally(itemId);
        // Applied — mark it fixed, not ignored: if a later rerun reports the
        // same field again, that means this fix didn't actually take, and it
        // should come back as active rather than staying hidden. See
        // resolveFindingStatus.
        await setResolution(finding, "fixed");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not apply fix");
      } finally {
        setFixingIds((prev) => {
          const next = new Set(prev);
          next.delete(finding.id);
          return next;
        });
      }
    },
    [meetingId, prefix, setResolution],
  );

  // Re-checking one item: the server swaps just that item's findings into the
  // stored review and returns the whole review, so this replaces `data`.
  const [recheckingItems, setRecheckingItems] = useState<ReadonlySet<string>>(new Set());
  const recheckItem = useCallback(
    async (itemId: string) => {
      if (!meetingId) return;
      setRecheckingItems((prev) => new Set(prev).add(itemId));
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/feedback/recheck`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemId }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
        if (body.data) setData(body.data);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not re-check this item");
      } finally {
        setRecheckingItems((prev) => {
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
      }
    },
    [meetingId, prefix],
  );

  const handleClose = useCallback(() => {
    if (generating) beginTileEntrance();
    setShown(false);
    setTimeout(() => closePanel(), SLIDE_MS);
  }, [generating, beginTileEntrance, closePanel]);

  useEffect(() => {
    setAnimatedClose(handleClose);
    return () => setAnimatedClose(null);
  }, [handleClose, setAnimatedClose]);

  // Ignored findings leave their severity bucket for good, on every future
  // rerun. Fixed findings leave it only through the review they were fixed
  // on — if a later rerun reports the exact same thing again, that is
  // evidence the fix didn't take, so resolveFindingStatus puts it back in
  // its severity bucket instead of hiding it. See resolveFindingStatus.
  const grouped = useMemo(() => {
    const groups: Record<TabKey, FeedbackFinding[]> = {
      critical: [],
      warning: [],
      suggestion: [],
      ignored: [],
      fixed: [],
    };
    if (!data) return groups;
    const acks = data.acks ?? [];
    const findings = data.meeting
      ? [meetingDetailsFinding(data.meeting), ...data.content.findings]
      : data.content.findings;
    for (const f of findings) {
      const status = resolveFindingStatus(f, acks, data.generatedAt);
      if (status === "active") groups[f.severity].push(f);
      else groups[status].push(f);
    }
    return groups;
  }, [data]);

  const counts = useMemo(
    () => ({
      critical: grouped.critical.length,
      warning: grouped.warning.length,
      suggestion: grouped.suggestion.length,
      ignored: grouped.ignored.length,
      fixed: grouped.fixed.length,
      total:
        grouped.critical.length +
        grouped.warning.length +
        grouped.suggestion.length +
        grouped.ignored.length +
        grouped.fixed.length,
    }),
    [grouped],
  );

  /**
   * What the game needs to know about the wait it is covering. "Ready" is the
   * run being over either way — an error is as much a reason to leave the
   * board as a clean result, and a player stuck on a failed run with no
   * prompt would sit there until they thought to close the panel.
   */
  const reviewReady = !generating && !loading && (data != null || error != null);
  // The meeting-details card is not something the review found.
  const foundCount = counts.total - (data?.meeting ? 1 : 0);
  const readyMessage = error
    ? "The review stopped with an error."
    : foundCount === 0
      ? "Review is ready — no issues flagged."
      : `Review is ready — ${foundCount} finding${foundCount === 1 ? "" : "s"}.`;

  // Keep the active tab pointed at a non-empty bucket.
  useEffect(() => {
    if (counts.total === 0) return;
    if (counts[activeTab] === 0) {
      const firstNonEmpty = TAB_ORDER.find((t) => counts[t] > 0);
      if (firstNonEmpty) setActiveTab(firstNonEmpty);
    }
  }, [counts, activeTab]);

  const playGameButton = (
    <Button size="sm" variant="outline" className="mt-2.5" onClick={() => setGameOpen(true)}>
      Play 2048 while you wait
    </Button>
  );

  if (!panel) return null;

  return (
    // Positioning shell — same trick as help / agenda: `md:p-4` leaves a
    // short gutter on all sides; the panel fills the rest. Slide-in keeps
    // the transform on an outer wrapper so the item-editor edge tabs (ported
    // into `#bd-qr-edge-tabs`) ride with the panel instead of waiting at the
    // end for it to arrive.
    //
    // Docks at --panel-dock-left (icon rail when collapseNav). The nav sets
    // --sidebar-width to nav chrome + panel so page content shifts clear.
    //
    // The fallback matters during a swap from the agenda drawer: for the
    // frame between that drawer unregistering and this panel registering,
    // nothing is docked and --panel-dock-left is unpublished. A literal
    // 4rem there assumed a collapsed nav and threw the panel to x=64 and
    // back. --sidebar-width is always set, and with nothing docked it is
    // exactly the nav's own width — which is where the panel belongs.
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 top-[calc(3.5rem+var(--banner-offset,0px))] bottom-0 z-30 flex md:inset-x-auto md:overflow-hidden md:top-[var(--banner-offset,0px)] md:left-[var(--panel-dock-left,var(--sidebar-width,4rem))] md:pb-4 md:pt-[43px]",
        // Beside the side-panel rail the sheet joins its edge and has no gutter
        // on its right; anywhere else it keeps the usual 16px all round.
        sideRail ? "md:pl-0" : "md:pl-4 md:pr-4",
      )}
    >
      <div
        className={cn(
          "pointer-events-auto relative flex h-full w-full sm:w-[440px]",
          sideRail && RAIL_SHEET_FRAME_CLASS,
          // Swapped in from the agenda drawer: no slide, and no transition to
          // animate the first paint either — it is already where it belongs.
          // Suppressed (Help / Do It For Me open) always takes the transition
          // path so the panel slides away even mid-swap.
          panel.instant && !quickPanelsSuppressed
            ? "translate-x-0"
            : cn(
                "transition-transform duration-300 ease-in-out",
                shown && !quickPanelsSuppressed
                  ? "translate-x-0"
                  // Past its own width by the shell's 1rem inset, so it ends
                  // fully behind the nav rather than 1rem short of it.
                  : "-translate-x-full md:-translate-x-[calc(100%+1rem)]",
              ),
        )}
      >
        <aside
          role="complementary"
          aria-label="Agenda Quality Review"
          className={cn(
            "flex h-full w-full flex-col",
            sideRail
              ? RAIL_SHEET_CLASS
              : "border-r border-border-light bg-card md:overflow-hidden md:rounded-lg md:border md:border-border-light",
          )}
        >
      {/* Header — single display title, matching the agenda quick view. */}
      <div className={RAIL_SHEET_HEADER_CLASS}>
        <div
          className="min-w-0 flex-1 text-[1.0625rem] font-semibold tracking-tight text-primary-900"
          style={{ fontFamily: "var(--font-display)" }}
        >
          Agenda Quality Review
        </div>
        <CollapseChevronButton onClick={handleClose} label="Close quality review" />
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* The game takes the body rather than sitting above the findings:
            results revealed under a board being played are results nobody
            reads. Progress stays on screen above it, so the wait is still
            visible while the player waits it out. */}
        {gameOpen && (
          <>
            {generating && (
              <div className="flex items-center gap-2 text-sm text-text-muted">
                <div className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-border-light border-t-primary-700" />
                <p className="min-w-0">
                  {streamedCount === 0
                    ? "Reviewing the agenda…"
                    : `Reviewing the agenda — ${streamedCount} finding${streamedCount === 1 ? "" : "s"} so far`}
                </p>
              </div>
            )}
            <WaitingGame2048
              reviewReady={reviewReady}
              readyMessage={readyMessage}
              onExit={() => setGameOpen(false)}
            />
          </>
        )}

        {!gameOpen && error && (
          <div className="rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger">
            {error}
            <RefusalLinks releasedMeeting={errorReleased} upgradeUrl={errorUpgradeUrl} />
          </div>
        )}

        {/* Any run in flight gets the hop — the same animation the AI Minutes
            tile runs — whether this is a first-ever run (the panel is empty)
            or a re-run over an existing review (the `data` branch below still
            renders its tabs and findings underneath, updating live as the new
            run streams in, exactly as before this always showed the hop). Its
            caption carries the same live finding count the old inline
            spinner used to show once streaming started, so re-running loses
            nothing by no longer showing that spinner separately.

            Bare rather than in a bordered tile. Inside a panel this narrow a
            bordered box reads as a card of content, which is exactly what it
            is not.

            `loading` keeps the spinner below instead. It is a fetch of the
            last stored review, usually over in a moment, and the hop would
            flash. */}
        {!gameOpen && generating && (
          <div className="flex flex-col items-center py-1">
            <HopLoader
              className="w-full"
              caption={
                streamedCount === 0
                  ? "Reviewing the agenda"
                  : `Reviewing the agenda — ${streamedCount} finding${streamedCount === 1 ? "" : "s"} so far`
              }
              sub="You can close this panel at any time and come back later — the review keeps running."
            />
            {playGameButton}
          </div>
        )}

        {!gameOpen && loading && !generating && !data && (
          <div className="flex items-start gap-3 py-1">
            <div className="mt-0.5 size-4 shrink-0 animate-spin rounded-full border-2 border-border-light border-t-primary-700" />
            <div className="min-w-0 text-sm text-text-muted">
              <p>Loading feedback…</p>
            </div>
          </div>
        )}

        {!gameOpen && !data && !loading && !generating && !error && (
          <div className="flex flex-col items-start gap-3 pt-1">
            <p className="text-sm leading-relaxed text-text-muted">
              Run a quality review to flag missing descriptions, items without motions, possible
              compliance issues, and other gaps before this meeting goes out.
            </p>
            <Button size="sm" onClick={runReview}>
              Run quality review
            </Button>
          </div>
        )}

        {!gameOpen && data && (
          <>
            {/* Summary — written last, so it stays hidden until the run lands. */}
            {!generating && (
              <div className="rounded-lg bg-surface p-3">
                <div className="mb-1 text-xs font-semibold uppercase tracking-[0.06em] text-text-muted">
                  Summary
                </div>
                <p className="text-sm leading-relaxed text-text">{data.content.summary || "—"}</p>
              </div>
            )}

            {counts.total === 0 && generating ? null : counts.total === 0 ? (
              <div className="rounded-lg border-l-4 border-success bg-success-bg px-4 py-3 text-sm font-medium text-success">
                No issues flagged. The agenda looks clean.
              </div>
            ) : (
              <>
                {!generating && (
                  <p className="text-sm text-text-muted">
                    Click a finding to open that item&apos;s edit page — this panel stays put.
                  </p>
                )}

                {/* Severity + Ignored/Fixed tabs — sticky so they stay
                    reachable while a long findings list scrolls underneath;
                    picking another category (or re-picking the open one)
                    doesn't need a scroll back up first. The ::before strip
                    is opaque padding above the row: the scroll area has
                    py-4, and a stuck row stops below the top edge, so
                    without it tiles scroll visibly through that gap. */}
                <div
                  ref={tabRowRef}
                  className="sticky top-0 z-10 grid grid-cols-5 gap-1 bg-card py-1.5 before:pointer-events-none before:absolute before:inset-x-[-1.25rem] before:bottom-full before:h-4 before:bg-card before:content-['']"
                >
                  {TAB_ORDER.map((tab) => {
                    const active = activeTab === tab;
                    const n = counts[tab];
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => selectTab(tab)}
                        disabled={n === 0}
                        className={cn(
                          "cursor-pointer rounded-lg border p-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          active ? TAB_ACTIVE[tab] : "border-border bg-surface text-text hover:bg-surface-warm",
                        )}
                      >
                        <div className="truncate text-[0.6875rem] font-semibold">{TAB_LABEL[tab]}</div>
                        <div className="mt-0.5 text-lg font-bold leading-none">{n}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Findings */}
                {grouped[activeTab].length === 0 ? (
                  <p className="text-sm text-text-muted">
                    No {TAB_LABEL[activeTab].toLowerCase()} findings.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {grouped[activeTab].map((f) => (
                      <FindingRow
                        key={f.id}
                        finding={f}
                        status={activeTab === "ignored" || activeTab === "fixed" ? activeTab : "active"}
                        onIgnore={() => setResolution(f, "ignore")}
                        onMarkFixed={() => setResolution(f, "fixed")}
                        onRestore={() => setResolution(f, "restore")}
                        onApplyFix={() => applyFix(f)}
                        fixing={fixingIds.has(f.id)}
                        acknowledgeOnly={f.id === MEETING_DETAILS_ID}
                        onRecheck={
                          f.scope.itemId && !generating
                            ? () => void recheckItem(f.scope.itemId!)
                            : undefined
                        }
                        rechecking={f.scope.itemId ? recheckingItems.has(f.scope.itemId) : false}
                        itemHref={
                          f.scope.itemId
                            ? `${prefix}/meetings/${meetingId}/items/${f.scope.itemId}`
                            : f.id === MEETING_DETAILS_ID
                              ? `${prefix}/meetings/${meetingId}/edit`
                              : null
                        }
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Footer — closing is the header X; Re-run is the only other action.
          The run's own timestamp sits beside it rather than mid-scroll in the
          body, same as AI Minutes / AI Review. Hidden under the game: the
          board carries its own controls, and a Re-run beneath it invites a
          click that throws the results away. */}
      {data && !gameOpen && (
        <div className="flex items-center justify-between gap-2 border-t border-border-light px-5 py-3">
          {/* Two lines, not one truncated one. `truncate` is
              white-space:nowrap plus an ellipsis, so the model — an id, and on
              the minutes review two of them joined with a plus — was cut off
              mid-word every time. The timestamp and the model are two
              different facts anyway: when the review ran, then what ran it.
              `break-words` covers an id with no spaces in it, and the model
              sits a shade lighter so the line worth scanning stays first.
              The other review's footer is laid out the same way. */}
          <span className="min-w-0 text-xs leading-snug text-text-muted">
            {!generating && data.generatedAt && (
              <>
                <span className="block">
                  Last reviewed {formatTimestamp(data.generatedAt)}
                </span>
                {data.model && (
                  <span className="block break-words text-text-light">
                    {data.model}
                  </span>
                )}
              </>
            )}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {/* The stored review as a PDF. Hidden mid-run: the route serves the
                last finished review, not the one streaming in. */}
            {!generating && data.generatedAt && (
              // Through the download shelf: the server builds this PDF on demand.
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  download(`${prefix}/api/meetings/${meetingId}/feedback-pdf`, {
                    label: "Quality Review (PDF)",
                  })
                }
              >
                <Download className="size-3.5" strokeWidth={2.5} />
                PDF
              </Button>
            )}
            <Button loading={generating} variant="outline" size="sm" onClick={runReview} >
              {generating ? "Reviewing…" : "Re-run"}
            </Button>
          </div>
        </div>
      )}
    </aside>
      </div>
    </div>
  );
}

/** Stable id for the meeting-details card; also its React key. */
const MEETING_DETAILS_ID = "meeting-details";

function formatMeetingDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Date(date + "T00:00:00").toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * The meeting's date, time and location as a finding card, so it sits in the
 * list with Fixed / Ignore like everything else. Built here from the meeting
 * row, live — the model is not asked to judge these (it cannot know the board
 * moved the meeting); this is a prompt for the secretary to check them by
 * eye. Critical so it is the first card on screen: a wrong date or place on a
 * posted agenda is a notice problem. The weekday is spelled out because a
 * wrong day is the easiest slip to catch.
 *
 * Its ack key is "meeting:meeting_details", so "Fixed" hides it for this
 * review and it comes back on the next rerun — each rerun asks again.
 */
function meetingDetailsFinding(meeting: FeedbackMeetingDetails): FeedbackFinding {
  const date = meeting.date ? formatMeetingDate(meeting.date) : "Date not set";
  const time = meeting.time.trim() || "Time not set";
  const location = meeting.location.trim() || "Location not set";
  return {
    id: MEETING_DETAILS_ID,
    severity: "critical",
    category: "meeting_details",
    scope: {},
    title: "Confirm the meeting date, time and location",
    detail: `${date} · ${time} · ${location}`,
    suggestedFix:
      "Not checked by AI. Compare these against the board's calendar and posted notice before publishing.",
  };
}

function FindingRow({
  finding,
  itemHref,
  status,
  onIgnore,
  onMarkFixed,
  onRestore,
  onApplyFix,
  fixing,
  acknowledgeOnly = false,
  onRecheck,
  rechecking = false,
}: {
  finding: FeedbackFinding;
  itemHref: string | null;
  status: FindingStatus;
  onIgnore: () => void;
  onMarkFixed: () => void;
  onRestore: () => void;
  onApplyFix: () => void;
  fixing: boolean;
  /** A confirm-it-yourself card (meeting date, time, place): one "Got it!" and nothing else. */
  acknowledgeOnly?: boolean;
  /** Re-review this finding's item only. Absent for findings without an item. */
  onRecheck?: () => void;
  rechecking?: boolean;
}) {
  const router = useRouter();
  const resolved = status !== "active";
  // Spelling only, and only when the model gave us a drop-in replacement for
  // one specific field — every other finding is advice a person has to act
  // on, not something safe to write back unattended.
  const autoFixable = finding.category === "spelling" && finding.fix != null && !resolved;

  function openItem() {
    if (!itemHref) return;
    // A finding that names exact words (a spelling fix, or any finding's
    // quote) leaves a note so the item page can show where they are. Cleared
    // on read, so it never outlives this hop.
    const target = finding.fix
      ? { field: finding.fix.field, finds: finding.fix.edits.map((e) => e.find) }
      : finding.quote
        ? { field: finding.quote.field, finds: [finding.quote.text] }
        : null;
    if (target && finding.scope.itemId && isHighlightField(target.field)) {
      setPendingHighlight({ itemId: finding.scope.itemId, field: target.field, finds: target.finds });
    }
    router.push(itemHref);
  }

  return (
    <li
      className={cn(
        "rounded-lg border border-border-light bg-surface px-3 py-2.5",
        itemHref && "cursor-pointer transition-colors hover:bg-surface-warm",
      )}
      onClick={itemHref ? openItem : undefined}
      onKeyDown={
        itemHref
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openItem();
              }
            }
          : undefined
      }
      role={itemHref ? "button" : undefined}
      tabIndex={itemHref ? 0 : undefined}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={cn(
            "min-w-0 text-sm font-semibold",
            itemHref ? "text-primary-700" : "text-text",
          )}
        >
          {finding.title}
        </span>
        {onRecheck && !resolved && (
          <button
            type="button"
            title="Re-check this item only"
            aria-label="Re-check this item"
            disabled={rechecking || fixing}
            className="-mr-1 -mt-0.5 shrink-0 rounded-md p-1.5 text-text-muted transition-colors hover:bg-surface-warm hover:text-text disabled:opacity-50"
            onClick={(e) => {
              e.stopPropagation();
              onRecheck();
            }}
          >
            <RefreshCw className={cn("size-3.5", rechecking && "animate-spin")} strokeWidth={2.5} />
          </button>
        )}
      </div>
      {resolved && (
        <div className="mt-1 flex items-center gap-1.5">
          <Badge variant={SEVERITY_BADGE[finding.severity]}>{SEVERITY_LABEL[finding.severity]}</Badge>
          <Badge variant="info">{status === "fixed" ? "Fixed" : "Ignored"}</Badge>
        </div>
      )}
      <p className="mt-1 text-sm leading-relaxed text-text">{finding.detail}</p>
      {finding.suggestedFix && (
        <p className="mt-1 text-xs leading-relaxed text-text-muted">
          <span className="font-semibold">Suggested fix: </span>
          {finding.suggestedFix}
        </p>
      )}
      <div className="mt-2.5 grid grid-cols-3 gap-2">
        {resolved ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            title="Restore"
            aria-label="Restore finding"
            className="h-auto w-full rounded-lg px-2 py-2.5 text-[0.8125rem] font-medium"
            onClick={(e) => {
              e.stopPropagation();
              onRestore();
            }}
          >
            <Undo2 className="size-3.5" strokeWidth={2.5} />
            Restore
          </Button>
        ) : acknowledgeOnly ? (
          <Button
            type="button"
            size="sm"
            variant="default"
            title="Confirmed — hide this until the next rerun"
            aria-label="Got it"
            className="col-start-3 h-auto w-full rounded-lg px-2 py-2.5 text-[0.8125rem] font-medium"
            onClick={(e) => {
              e.stopPropagation();
              onMarkFixed();
            }}
          >
            <Check className="size-3.5" strokeWidth={2.5} />
            Got it!
          </Button>
        ) : (
          <>
            {autoFixable && (
              <Button
                type="button"
                size="sm"
                variant="default"
                title="Apply the suggested fix"
                aria-label="Fix this finding"
                loading={fixing}
                className="col-start-1 h-auto w-full rounded-lg bg-success px-2 py-2.5 text-[0.8125rem] font-medium text-white hover:bg-success/90"
                onClick={(e) => {
                  e.stopPropagation();
                  onApplyFix();
                }}
              >
                {!fixing && <Wand2 className="size-3.5" strokeWidth={2.5} />}
                {fixing ? "Fixing…" : "Fix this"}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              title="I already fixed this myself — hide it unless it comes back on a rerun"
              aria-label="Mark finding as fixed"
              disabled={fixing}
              className="col-start-2 h-auto w-full rounded-lg px-2 py-2.5 text-[0.8125rem] font-medium"
              onClick={(e) => {
                e.stopPropagation();
                onMarkFixed();
              }}
            >
              <Check className="size-3.5" strokeWidth={2.5} />
              Mark as fixed
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              title="Dismiss — stays hidden on every future rerun"
              aria-label="Ignore finding"
              disabled={fixing}
              className="col-start-3 h-auto w-full rounded-lg px-2 py-2.5 text-[0.8125rem] font-medium"
              onClick={(e) => {
                e.stopPropagation();
                onIgnore();
              }}
            >
              <EyeOff className="size-3.5" strokeWidth={2.5} />
              Ignore
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
