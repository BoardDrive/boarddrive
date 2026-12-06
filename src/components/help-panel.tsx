"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  ChevronDown,
  CircleHelp,
  CirclePlay,
  Loader2,
  MessageCircle,
  MousePointerClick,
  Play,
  Search,
  SquareArrowRight,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  MEETING_TILE_ICON,
  MEETING_TILE_ICON_STROKE,
  MEETING_TILE_LABEL,
} from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/role-context";
import { useLeftDock } from "@/lib/left-dock-context";
import { leftDockSheetClearance, useLeftDockPush } from "@/lib/use-left-dock-push";
import { useNavRoom } from "@/lib/use-nav-room";
import { useHelp, startTour, spotlightTarget, HELP_PANEL_WIDTH } from "@/lib/help-context";
import { groupTopicsForBrowse } from "@/lib/help/registry";
import type { HelpTopic } from "@/lib/help/types";
import { rankHelpTopics } from "@/lib/help/search";
import { HelpTopicBody } from "@/components/help-topic-body";
import { HelpVideoDialog } from "@/components/help-video-dialog";
import { useTypewriter } from "@/lib/use-typewriter";
import BoardDriveLoader from "@/components/boarddrive-loader";
import { getPublicConfig } from "@/lib/public-config";
import { guideVideo, guideVideoSeconds } from "@/lib/help/guides";
import { canPublishMeeting } from "@/lib/permissions";

/** Paths where the panel never mounts — mirrors mobile-header's exclusions. */
const HIDDEN_PREFIXES = ["/platform", "/login", "/auth"];
const HIDDEN_CONTAINS = ["/quality-review"];

type HelpTurn = {
  question: string;
  answer: string;
  citedTopicIds: string[];
  answered: boolean;
};

type UpcomingMeeting = { id: string; title: string; date: string };

/** Pulls ids out of the live route so a topic's ":meetingId" href resolves to
 *  the meeting the user is actually looking at. */
function routeIds(pathname: string): { meetingId?: string; itemId?: string } {
  const meeting = pathname.match(/\/meetings\/([^/]+)/);
  const item = pathname.match(/\/items\/([^/]+)/);
  return { meetingId: meeting?.[1], itemId: item?.[1] };
}

function formatMeetingDate(dateStr: string): string {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

/** Reveal pace for the "Searching…" placeholder — deliberately slow, since
 *  it exists to be read while the real answer is still on its way. */
const SEARCHING_TYPE_INTERVAL_MS = 32;
/** Reveal pace for the streamed answer itself — smooth but brisk. */
const ANSWER_TYPE_INTERVAL_MS = 16;
/** Question length shown in the "Searching…" line before it's truncated. */
const SEARCHING_QUESTION_PREVIEW_CHARS = 70;

/** At most one help warm-up per minute per page: focus and every keystroke
 *  call it, and an instance stays warm for minutes after one request. */
const ASK_WARM_UP_INTERVAL_MS = 60_000;
let lastAskWarmUpAt = 0;

interface TopicActionContext {
  topic: HelpTopic;
  anchorHere: boolean;
  suggestedMeeting: UpcomingMeeting | null;
  href: string | null;
  suggestedHref: string | null;
  pathname: string;
}

/**
 * What HelpTopicActions will render for a topic. Split out so a caller can ask
 * in advance whether anything renders at all — a cited topic with no tour and
 * no page of its own has no actions, and the assistant answer needs to know
 * that before it lays out a container for them.
 */
function topicActionState(ctx: TopicActionContext) {
  const { topic, anchorHere, suggestedMeeting, href, suggestedHref, pathname } = ctx;
  const needsMeeting =
    !!topic.href?.includes(":meetingId") && !topic.href.includes(":itemId");
  const showMeHere = !!topic.tour && (anchorHere || !!href);
  const showMeSuggested = !!topic.tour && !!suggestedHref && !!suggestedMeeting;
  const navigateHint =
    topic.tour && !showMeHere && !showMeSuggested
      ? needsMeeting
        ? "Create a meeting to see this in place."
        : topic.href?.includes(":itemId")
          ? "Open an agenda item to see this in place."
          : "Open the page this applies to, to see it in place."
      : null;
  const showOpenPage = !!href && !anchorHere && href !== pathname;

  return {
    showMeHere,
    showMeSuggested,
    navigateHint,
    showOpenPage,
    any: showOpenPage || showMeHere || showMeSuggested || !!navigateHint || !!topic.hasVideo,
  };
}

/** Open page, then Show me (a square) beside the guide's video (a frame of it), then navigate hints. */
function HelpTopicActions({
  onShowMe,
  onOpenPage,
  onWatchVideo,
  ...ctx
}: TopicActionContext & {
  onShowMe: (meetingIdOverride?: string, origin?: { x: number; y: number }) => void;
  onOpenPage: () => void;
  onWatchVideo: (topic: HelpTopic) => void;
}) {
  const { suggestedMeeting, topic } = ctx;
  const { showMeHere, showMeSuggested, navigateHint, showOpenPage } = topicActionState(ctx);
  const video = topic.hasVideo ? guideVideo(topic.guide) : null;
  const seconds = video && topic.guide ? guideVideoSeconds(topic.guide) : null;

  return (
    <>
      {showOpenPage && (
        <button
          type="button"
          onClick={onOpenPage}
          className="mb-3 flex items-center gap-1.5 text-sm font-bold text-foreground hover:underline"
        >
          <SquareArrowRight className="size-4 shrink-0 text-emerald-600" strokeWidth={2} />
          Open page
        </button>
      )}
      {(showMeHere || video) && (
        // Columns at 9:16 so the Show me square is exactly as tall as the
        // 16:9 video beside it.
        <div
          className={cn(
            "mb-3 grid gap-2",
            showMeHere && video ? "grid-cols-[9fr_16fr]" : showMeHere ? "grid-cols-[7rem]" : "grid-cols-1"
          )}
        >
          {showMeHere && (
            <button
              type="button"
              onClick={(e) => onShowMe(undefined, { x: e.clientX, y: e.clientY })}
              // Icon and label sized like the meeting tile buttons (Edit, View…).
              className="flex aspect-square flex-col items-center justify-center gap-2 rounded-lg bg-accent-600 p-2 text-white transition-opacity hover:opacity-90"
            >
              <MousePointerClick className={MEETING_TILE_ICON} strokeWidth={MEETING_TILE_ICON_STROKE} />
              <span className={MEETING_TILE_LABEL}>Show me</span>
            </button>
          )}
          {video && (
            <button
              type="button"
              onClick={() => onWatchVideo(topic)}
              aria-label={`Watch video: ${topic.title}`}
              className="group relative aspect-video overflow-hidden rounded-lg border-2 bg-primary-900"
              // Same yellow as the sheet's Watch help videos button.
              style={{ borderColor: "var(--brand-accent, #FFB92A)" }}
            >
              {/* A frame of the video itself (its poster). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={video.poster} alt="" className="absolute inset-0 size-full object-cover" />
              <span className="absolute inset-0 bg-black/25 transition-colors group-hover:bg-black/10" />
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="flex size-11 items-center justify-center rounded-full bg-white/95 text-primary-900 shadow-md transition-transform group-hover:scale-105">
                  <Play className="ml-0.5 size-5 fill-current" strokeWidth={2} />
                </span>
              </span>
              {seconds !== null && (
                <span className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                  {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
                </span>
              )}
            </button>
          )}
        </div>
      )}
      {showMeSuggested && suggestedMeeting && (
        <button
          type="button"
          onClick={(e) => onShowMe(suggestedMeeting.id, { x: e.clientX, y: e.clientY })}
          className="mb-3 flex items-start gap-1.5 text-left text-sm font-bold text-foreground hover:underline"
        >
          <SquareArrowRight
            className="mt-0.5 size-4 shrink-0 text-emerald-600"
            strokeWidth={2}
          />
          <span>
            Go to the {formatMeetingDate(suggestedMeeting.date)} meeting to see this in place.
          </span>
        </button>
      )}
      {navigateHint && (
        <p className="mb-3 flex items-start gap-1.5 text-sm font-bold text-foreground">
          <SquareArrowRight
            className="mt-0.5 size-4 shrink-0 text-emerald-600"
            strokeWidth={2}
          />
          <span>{navigateHint}</span>
        </p>
      )}
    </>
  );
}

function TopicSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="px-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </h3>
      <ul className="space-y-2">{children}</ul>
    </section>
  );
}

function HelpTopicRow({
  topic,
  isOpen,
  anchorHere,
  suggestedMeeting,
  href,
  suggestedHref,
  pathname,
  onExpand,
  onShowMe,
  onOpenPage,
  onWatchVideo,
}: {
  topic: HelpTopic;
  isOpen: boolean;
  anchorHere: boolean;
  suggestedMeeting: UpcomingMeeting | null;
  href: string | null;
  suggestedHref: string | null;
  pathname: string;
  onExpand: () => void;
  onShowMe: (meetingIdOverride?: string, origin?: { x: number; y: number }) => void;
  onOpenPage: () => void;
  onWatchVideo: (topic: HelpTopic) => void;
}) {
  return (
    <li className="overflow-hidden rounded-xl border border-border">
      <button
        type="button"
        onClick={onExpand}
        aria-expanded={isOpen}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
      >
        <span className="flex-1 text-sm font-medium text-foreground">{topic.title}</span>
        {topic.requiresPro && (
          <Badge variant="info" className="shrink-0">
            Paid plan
          </Badge>
        )}
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            isOpen && "rotate-180"
          )}
          strokeWidth={2}
        />
      </button>
      {isOpen && (
        <div className="border-t border-border px-3 py-3">
          <HelpTopicActions
            topic={topic}
            anchorHere={anchorHere}
            suggestedMeeting={suggestedMeeting}
            href={href}
            suggestedHref={suggestedHref}
            pathname={pathname}
            onShowMe={onShowMe}
            onOpenPage={onOpenPage}
            onWatchVideo={onWatchVideo}
          />
          <HelpTopicBody body={topic.body} />
        </div>
      )}
    </li>
  );
}

export default function HelpPanel() {
  const { open, focusTopicId, closePanel } = useHelp();
  const { user, tenantSlug, isProEnabled } = useRole();
  const pathname = usePathname();
  const router = useRouter();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const hidden =
    !user ||
    HIDDEN_PREFIXES.some((p) => pathname.startsWith(p) || pathname.startsWith(`${prefix}${p}`)) ||
    HIDDEN_CONTAINS.some((p) => pathname.includes(p));

  // Same room question as the agenda quick view and the quality review:
  // push the page aside when the sheet would cover it, and give up the nav's
  // labels only when the window cannot hold nav, sheet and a usable page.
  // `shown` so a route that does not draw the sheet (platform, login) cannot
  // keep holding the page aside after navigation.
  const shown = open && !hidden;
  const { setDockOpen } = useLeftDock();
  const dockClaim = leftDockSheetClearance(HELP_PANEL_WIDTH);
  const pushing = useLeftDockPush(dockClaim, shown, { pushWithoutColumn: true });
  const collapseNav = useNavRoom(dockClaim, shown);
  useEffect(() => {
    setDockOpen("help", shown, pushing ? dockClaim : 0, {
      collapseNav,
      overlay: !pushing,
    });
    return () => setDockOpen("help", false);
  }, [shown, pushing, collapseNav, setDockOpen, dockClaim]);

  const [topics, setTopics] = useState<HelpTopic[] | null>(null);
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  // Whether the expanded topic's tour anchor is present on the page right now.
  // Decides between running the tour here and navigating to it first.
  const [anchorHere, setAnchorHere] = useState(false);
  // Meeting to offer when a topic needs :meetingId but the user isn't on a
  // meeting page: the soonest upcoming one, or the most recent if none ahead.
  const [suggestedMeeting, setSuggestedMeeting] = useState<UpcomingMeeting | null>(null);
  // Topic whose video is currently playing in the HelpVideoDialog, or null.
  const [videoTopic, setVideoTopic] = useState<HelpTopic | null>(null);
  // A ref, not state: nothing renders from it, and keeping it out of state
  // means the pathname effect below doesn't have to call setState to clear it.
  const pendingTourRef = useRef<{
    href: string;
    target: string;
    origin?: { x: number; y: number };
    openTrigger?: string;
  } | null>(null);
  const loadedRef = useRef(false);
  const assistantConfigFetchedRef = useRef(false);

  // Ask mode. Gated on the tenant toggle, which /api/config/public exposes.
  const [askEnabled, setAskEnabled] = useState(false);
  const [assistantConfigReady, setAssistantConfigReady] = useState(false);
  const [question, setQuestion] = useState("");
  // A question is in flight — from the moment it's asked until its answer has
  // finished typing out — whenever this is set. There's no separate "asking"
  // flag: the request can finish well before the typewriter below catches up,
  // and the composer should stay busy for the whole visible turn, not just
  // the network part of it.
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  // Prose streamed in for the in-flight turn. Cumulative, not incremental —
  // each SSE "delta" event carries the full safe-to-show answer so far, so
  // this is just replaced, never appended to. Once the turn resolves (SSE
  // "done"/"error", or the non-streaming fallback) this is set to the final
  // answer text so the typewriter has a target to finish revealing.
  const [streamingAnswer, setStreamingAnswer] = useState<string | null>(null);
  // The resolved turn, held back from `turns` until the typewriter has fully
  // revealed its answer — see the commit effect below. Keeps the transition
  // from "still typing" to "part of the conversation" from jump-cutting.
  const [pendingFinal, setPendingFinal] = useState<HelpTurn | null>(null);
  const [turns, setTurns] = useState<HelpTurn[]>([]);
  // Answer text as revealed to the reader so far — lags `streamingAnswer` on
  // purpose, see useTypewriter. Nothing has streamed yet while this is "".
  const displayedAnswer = useTypewriter(streamingAnswer ?? "", ANSWER_TYPE_INTERVAL_MS);
  // "Searching help guides to answer …" only exists before the first answer
  // token shows up — once streamingAnswer is set, its target collapses to ""
  // and the placeholder gets out of the way of the real answer bubble.
  const searchingMessage = pendingQuestion
    ? `Searching help guides to answer "${
        pendingQuestion.length > SEARCHING_QUESTION_PREVIEW_CHARS
          ? `${pendingQuestion.slice(0, SEARCHING_QUESTION_PREVIEW_CHARS)}…`
          : pendingQuestion
      }"…`
    : "";
  const displayedSearching = useTypewriter(
    streamingAnswer ? "" : searchingMessage,
    SEARCHING_TYPE_INTERVAL_MS
  );
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Expand the deep-linked topic when the panel is opened pointing at one.
  // Adjusting state during render (React's documented pattern for reacting to
  // a changed input) rather than in an effect, which would cascade a render.
  const [lastFocus, setLastFocus] = useState<string | null>(focusTopicId);
  if (focusTopicId !== lastFocus) {
    setLastFocus(focusTopicId);
    if (focusTopicId) setOpenId(focusTopicId);
  }

  // Fetch once on first open — the corpus is static per role, so there's
  // nothing to refresh on later opens.
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    fetch(`${prefix}/api/help/topics`)
      .then((r) => r.json())
      .then((d) => setTopics(d.topics ?? []))
      .catch(() => setTopics([]));
  }, [open, prefix]);

  // Refreshed on every open (unlike topics): meetings come and go while the
  // app is up. Prefer the soonest upcoming meeting — the one the user is most
  // likely working on — falling back to the most recent past one.
  useEffect(() => {
    if (!open || !tenantSlug) return;
    fetch(`${prefix}/api/meetings/sidebar`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const first =
          (Array.isArray(d?.upcoming) ? d.upcoming[0] : null) ??
          (Array.isArray(d?.archived) ? d.archived[0] : null);
        setSuggestedMeeting(
          first && typeof first.id === "string" && typeof first.date === "string"
            ? { id: first.id, title: first.title ?? "", date: first.date }
            : null
        );
      })
      .catch(() => setSuggestedMeeting(null));
  }, [open, prefix, tenantSlug]);

  useEffect(() => {
    if (!open) return;
    if (assistantConfigFetchedRef.current) {
      setAssistantConfigReady(true);
      return;
    }
    // Anonymous: the route is behind requireAuth() and would 401, so skip the
    // request and hand the chain the null it would have produced (#898).
    (user ? getPublicConfig(prefix) : Promise.resolve(null))
      .then((c) => {
        // Null payload (anonymous, or the read failed) takes the fail-closed
        // path below rather than reading flags off nothing.
        if (!c) throw new Error("no config");
        const fromFeatures = c.features?.helpAssistantEnabled?.enabled;
        if (fromFeatures === true) {
          setAskEnabled(true);
          return;
        }
        if (fromFeatures === false) {
          setAskEnabled(false);
          return;
        }
        // Legacy fallback when features block is missing.
        setAskEnabled(!!c.proEnabled && !!c.helpAssistantEnabled);
      })
      .catch(() => {
        // Fail closed. This used to enable the drawer for any Pro tenant when
        // the config fetch failed, which showed the assistant to districts that
        // had deliberately turned it off — /api/help/ask enforces the setting
        // server-side, so all they got was a box that 403s. The article list is
        // still there either way.
        setAskEnabled(false);
      })
      .finally(() => {
        assistantConfigFetchedRef.current = true;
        setAssistantConfigReady(true);
      });
  }, [open, prefix, user]);

  /** Article browse only when the assistant is confirmed off for this district. */
  const showArticleBrowse = assistantConfigReady && !askEnabled;
  /** Ask UI when enabled, or optimistically for Pro until config resolves. */
  const showAskAssistant = askEnabled || (!assistantConfigReady && isProEnabled);

  // Close on Escape so the panel behaves like the app's other overlays.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closePanel]);

  // Keep the newest turn in view, same as the library's chat.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, pendingQuestion, streamingAnswer]);

  // Cross-page "Show me": once the router has landed on the topic's page,
  // ring its target. The delay lets the destination page mount its
  // data-tour anchors before the spotlight looks for them.
  useEffect(() => {
    const pending = pendingTourRef.current;
    if (!pending || pathname !== pending.href) return;
    pendingTourRef.current = null;
    const t = setTimeout(
      () =>
        spotlightTarget(pending.target, {
          origin: pending.origin,
          openTrigger: pending.openTrigger,
        }),
      700
    );
    return () => clearTimeout(t);
  }, [pathname]);

  const resolveHref = useCallback(
    (topic: HelpTopic, meetingIdOverride?: string): string | null => {
      if (!topic.href) return null;
      const { meetingId: routeMeetingId, itemId } = routeIds(pathname);
      const meetingId = meetingIdOverride ?? routeMeetingId;
      if (topic.href.includes(":meetingId") && !meetingId) return null;
      if (topic.href.includes(":itemId") && !itemId) return null;
      const resolved = topic.href
        .replace(":meetingId", meetingId ?? "")
        .replace(":itemId", itemId ?? "");
      return `${prefix}${resolved}`;
    },
    [pathname, prefix]
  );

  // Rank by relevance, then when searching put tour-backed "Show me" first
  // (still score-ordered inside each group). Cap search hits so the list
  // stays scannable; browse (empty query) shows the full corpus.
  const results = useMemo(() => {
    const ranked = rankHelpTopics(topics ?? [], query);
    return query.trim() ? ranked.slice(0, 6) : ranked;
  }, [query, topics]);

  const grouped = useMemo(() => {
    if (!query.trim()) return null;
    const showMe: HelpTopic[] = [];
    const describe: HelpTopic[] = [];
    for (const topic of results) {
      (topic.tour ? showMe : describe).push(topic);
    }
    return { showMe, describe };
  }, [query, results]);

  // Whether we're already on the topic's page. For most targets that's
  // "does the data-tour node exist right now" — but a target behind an
  // openTrigger (e.g. one status option in a closed Tools menu) never exists
  // until the menu opens, so check the trigger's presence instead.
  const hasAnchor = (topic: HelpTopic): boolean => {
    if (!topic.tour) return false;
    const selector = topic.tour.openTrigger ?? topic.tour.target;
    return !!document.querySelector(`[data-tour="${selector}"]`);
  };

  const expand = (topic: HelpTopic, isOpen: boolean) => {
    setOpenId(isOpen ? null : topic.id);
    setAnchorHere(!isOpen && hasAnchor(topic));
  };

  /**
   * Resolves the in-flight turn — but doesn't add it to `turns` yet. It waits
   * in `pendingFinal` until the typewriter has finished revealing its answer
   * (see the commit effect below), so the bubble never jump-cuts from a
   * partially-typed answer straight to the full one.
   */
  const finishTurn = (q: string, data: { answer?: string; error?: string; citedTopicIds?: string[]; answered?: boolean }) => {
    const answer = data.answer ?? data.error ?? "Something went wrong.";
    // The typewriter's target — the only text it ever sees for the
    // non-streaming fallback path, and the authoritative final text
    // (superseding whatever partial prose it was mid-revealing) otherwise.
    setStreamingAnswer(answer);
    setPendingFinal({
      question: q,
      answer,
      citedTopicIds: data.citedTopicIds ?? [],
      answered: data.answered !== false,
    });
  };

  /**
   * Reads the help answer as it streams in (see /api/help/ask's SSE branch).
   * Each "delta" event carries the full safe-to-show prose so far, which
   * `finishTurn`-adjacent state just replaces — the citations only arrive on
   * the final "done" event, once the model has actually finished.
   */
  const readHelpStream = async (q: string, body: ReadableStream<Uint8Array>) => {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let settled = false;

    while (!settled) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const raw of events) {
        let eventName = "message";
        let dataStr = "";
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(dataStr);
        } catch {
          continue;
        }
        if (eventName === "delta") {
          setStreamingAnswer(typeof data.answer === "string" ? data.answer : "");
        } else if (eventName === "done" || eventName === "error") {
          settled = true;
          finishTurn(q, data);
        }
      }
    }
    if (!settled) {
      finishTurn(q, { error: "Something went wrong." });
    }
  };

  // Warm /api/help/ask while the question is being typed (see its GET
  // handler). Only where the assistant is on — the route 403s otherwise — and
  // never in the demo, which answers unknown routes with a signup prompt.
  // Throttled per page; fire-and-forget, so a failure only means the question
  // runs as it did before.
  const warmAsk = () => {
    if (!askEnabled || !tenantSlug || tenantSlug === "demo") return;
    const now = Date.now();
    if (now - lastAskWarmUpAt < ASK_WARM_UP_INTERVAL_MS) return;
    lastAskWarmUpAt = now;
    fetch(`${prefix}/api/help/ask`, { cache: "no-store" }).catch(() => {});
  };

  // `asked` sends a suggestion straight away instead of filling the composer.
  const ask = async (asked?: string) => {
    const q = (asked ?? question).trim();
    if (!q || pendingQuestion) return;
    setPendingQuestion(q);
    setStreamingAnswer(null);
    setPendingFinal(null);
    setQuestion("");
    const history = turns.flatMap((t) => [
      { role: "user" as const, content: t.question },
      { role: "assistant" as const, content: t.answer },
    ]);
    try {
      const res = await fetch(`${prefix}/api/help/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          question: q,
          currentPath: pathname,
          history,
        }),
      });
      // A non-streaming response covers a 4xx/5xx before generation starts, and
      // is also the fallback shape if something between here and the server
      // strips the Accept header and answers with plain JSON anyway.
      if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        await readHelpStream(q, res.body);
      } else {
        const data = await res.json();
        finishTurn(q, data);
      }
    } catch {
      finishTurn(q, { error: "Couldn't reach the help service." });
    }
    // No `finally` clearing pendingQuestion here — that happens once the
    // typewriter finishes revealing the resolved answer, in the commit
    // effect just below.
  };

  /**
   * Commits `pendingFinal` into `turns` once the typewriter has caught all
   * the way up to its answer — i.e. the bubble the user has been reading
   * finishes exactly where the permanent turn picks up, with no visible jump.
   */
  useEffect(() => {
    if (!pendingFinal) return;
    if (displayedAnswer.length < pendingFinal.answer.length) return;
    setTurns((prev) => [...prev, pendingFinal]);
    setPendingQuestion(null);
    setStreamingAnswer(null);
    setPendingFinal(null);
  }, [pendingFinal, displayedAnswer]);

  /** Drops the conversation, mirroring Do It For Me's Clear. */
  const resetConversation = () => {
    setTurns([]);
    setQuestion("");
    setPendingQuestion(null);
    setStreamingAnswer(null);
    setPendingFinal(null);
  };

  const citedTopicsForTurn = (ids: string[]) =>
    ids
      .map((id) => (topics ?? []).find((t) => t.id === id))
      .filter((t): t is HelpTopic => !!t);

  const showMe = (topic: HelpTopic, meetingIdOverride?: string, origin?: { x: number; y: number }) => {
    if (!topic.tour) return;
    const href = resolveHref(topic, meetingIdOverride);
    const openTrigger = topic.tour.openTrigger;
    const onPage = !meetingIdOverride && (hasAnchor(topic) || href === pathname);
    if (onPage) {
      spotlightTarget(topic.tour.target, { origin, openTrigger });
      return;
    }
    if (!href) return;
    pendingTourRef.current = { href, target: topic.tour.target, origin, openTrigger };
    router.push(href);
  };

  const topicLinks = (topic: HelpTopic) => {
    const href = resolveHref(topic);
    const needsMeeting =
      !!topic.href?.includes(":meetingId") && !topic.href.includes(":itemId");
    const suggestedHref =
      !href && needsMeeting && suggestedMeeting
        ? resolveHref(topic, suggestedMeeting.id)
        : null;
    return { href, suggestedHref };
  };

  const topicRow = (topic: HelpTopic) => {
    const { href, suggestedHref } = topicLinks(topic);
    return (
      <HelpTopicRow
        key={topic.id}
        topic={topic}
        isOpen={openId === topic.id}
        anchorHere={anchorHere}
        suggestedMeeting={suggestedMeeting}
        href={href}
        suggestedHref={suggestedHref}
        pathname={pathname}
        onExpand={() => expand(topic, openId === topic.id)}
        onShowMe={(meetingIdOverride, origin) => showMe(topic, meetingIdOverride, origin)}
        onOpenPage={() => {
          if (!href) return;
          router.push(href);
        }}
        onWatchVideo={setVideoTopic}
      />
    );
  };

  const tourButton = (
    <button
      type="button"
      onClick={() => {
        closePanel();
        startTour();
      }}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Play className="size-3.5" strokeWidth={2} />
      Tour this page
    </button>
  );

  const closeButton = (
    <button
      type="button"
      onClick={closePanel}
      aria-label="Close help"
      className="rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
    >
      <X className="size-4" strokeWidth={2} />
    </button>
  );

  // Pill composer, same shape as the Do It For Me drawer's: a bordered rounded
  // card holding the input and a circular accent submit button.
  const askComposer = (resting: boolean) => (
    <form
      className="flex items-center gap-2 rounded-2xl border border-border bg-card p-2 pl-4 shadow-sm"
      onSubmit={(e) => {
        e.preventDefault();
        ask();
      }}
    >
      <input
        value={question}
        onChange={(e) => {
          setQuestion(e.target.value);
          warmAsk();
        }}
        onFocus={warmAsk}
        placeholder={resting ? "Ask a question" : "Ask a follow-up…"}
        maxLength={400}
        disabled={!!pendingQuestion}
        aria-label="Ask a help question"
        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
      />
      <button
        type="submit"
        disabled={!!pendingQuestion || !question.trim()}
        aria-label="Ask"
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-600 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
      >
        {pendingQuestion ? (
          <Loader2 className="size-4 animate-spin" strokeWidth={2} />
        ) : (
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        )}
      </button>
    </form>
  );

  if (hidden) return null;

  // Resting: the panel just opened and nothing has been asked yet. The
  // greeting, the Ask box and the suggestions sit centred in the sheet; once a
  // question is in flight or answered, the same sheet becomes a conversation
  // with the composer at the bottom. The header and the Watch help videos
  // footer stay put across both.
  const askResting = showAskAssistant && turns.length === 0 && !pendingQuestion;
  const firstName = user?.name?.trim().split(/\s+/)[0] ?? "";
  // People who run meetings get the questions they ask most; everyone else
  // gets the first guides written for their role.
  const suggestions = canPublishMeeting(user)
    ? [
        "How do I publish a meeting?",
        "What do Draft, Review, and Published mean?",
        "How do I create a meeting?",
      ]
    : (topics ?? []).slice(0, 3).map((t) => t.title);

  return (
    // Same left-dock sheet shell as AI Quality Review / agenda preview:
    // full-height panel inset with md:p-4 and rounded-lg on all corners —
    // not the short centered card flush to the rail.
    <div
      className="pointer-events-none fixed inset-x-0 top-[calc(3.5rem+var(--banner-offset,0px))] bottom-0 z-30 flex md:inset-x-auto md:top-[var(--banner-offset,0px)] md:left-[var(--panel-dock-left,var(--sidebar-width,4rem))] md:p-4"
      aria-hidden={!open}
    >
      <AnimatePresence>
        {open && (
          <motion.aside
            key="help-panel"
            role="complementary"
            aria-label="Help"
            initial={{ x: -HELP_PANEL_WIDTH }}
            animate={{ x: 0 }}
            exit={{ x: -HELP_PANEL_WIDTH }}
            transition={{ type: "tween", duration: 0.22, ease: "easeOut" }}
            className={cn(
              "pointer-events-auto flex h-full w-full flex-col border-r border-border-light bg-card",
              "md:w-[440px] md:overflow-hidden md:rounded-lg md:border md:border-border-light md:shadow-[var(--shadow-sm)]"
            )}
          >
            {showAskAssistant ? (
              <>
                <header className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-3.5">
                  <CircleHelp className="size-[18px] shrink-0 text-foreground" strokeWidth={2} />
                  <h2 className="flex-1 font-display text-base font-extrabold tracking-tight text-foreground">
                    How can I help?
                  </h2>
                  {tourButton}
                  {!askResting && (
                    <button
                      type="button"
                      onClick={resetConversation}
                      className="rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      Clear
                    </button>
                  )}
                  {closeButton}
                </header>

                {askResting ? (
                  <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
                    <div className="flex min-h-full flex-col justify-center gap-4">
                      <div className="flex flex-col items-center text-center">
                        <p className="text-base font-bold text-foreground">
                          {firstName ? `Hi ${firstName}! ` : ""}What are you working on?
                        </p>
                        <p className="mt-2 max-w-[22rem] text-[13px] leading-relaxed text-muted-foreground">
                          Ask me anything about BoardDrive. I&rsquo;ll answer in short steps, and{" "}
                          <strong className="font-semibold text-foreground">Show me</strong> points
                          to the right spot on your screen.
                        </p>
                      </div>
                      {askComposer(true)}
                      {suggestions.length > 0 && (
                        <div>
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                            Try asking
                          </p>
                          <ul className="space-y-2">
                            {suggestions.map((text) => (
                              <li key={text}>
                                <button
                                  type="button"
                                  onClick={() => ask(text)}
                                  className="group flex w-full items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-muted"
                                >
                                  <MessageCircle
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    strokeWidth={2}
                                  />
                                  <span className="min-w-0 flex-1">{text}</span>
                                  <ArrowRight
                                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                                    strokeWidth={2}
                                  />
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div ref={chatScrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                      <div className="space-y-4">
                        {turns.map((t, i) => {
                          const cited = citedTopicsForTurn(t.citedTopicIds);
                          const primary = cited[0]
                            ? { topic: cited[0], ...topicLinks(cited[0]) }
                            : null;
                          const showPrimaryActions =
                            !!primary &&
                            topicActionState({
                              topic: primary.topic,
                              anchorHere: hasAnchor(primary.topic),
                              suggestedMeeting,
                              href: primary.href,
                              suggestedHref: primary.suggestedHref,
                              pathname,
                            }).any;
                          return (
                            <div key={i} className="space-y-3">
                              <div className="flex justify-end">
                                <div className="max-w-[92%] rounded-2xl rounded-tr-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                                  {t.question}
                                </div>
                              </div>
                              <div className="flex justify-start">
                                <div className="max-w-[92%] rounded-2xl rounded-tl-sm border border-border bg-card px-3 py-2.5">
                                  <HelpTopicBody body={t.answer} />
                                  {/* What to do next: the first cited guide's Show me and
                                      its video. Only the first — with two, there was no
                                      telling which action belonged to which guide. */}
                                  {showPrimaryActions && primary && (
                                    <div className="mt-3 [&>*:last-child]:mb-0">
                                      <HelpTopicActions
                                        topic={primary.topic}
                                        anchorHere={hasAnchor(primary.topic)}
                                        suggestedMeeting={suggestedMeeting}
                                        href={primary.href}
                                        suggestedHref={primary.suggestedHref}
                                        pathname={pathname}
                                        onShowMe={(meetingIdOverride, origin) =>
                                          showMe(primary.topic, meetingIdOverride, origin)
                                        }
                                        onOpenPage={() => {
                                          if (primary.href) router.push(primary.href);
                                        }}
                                        onWatchVideo={setVideoTopic}
                                      />
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                        {pendingQuestion && (
                          <div className="space-y-3">
                            <div className="flex justify-end">
                              <div className="max-w-[92%] rounded-2xl rounded-tr-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                                {pendingQuestion}
                              </div>
                            </div>
                            <div className="flex justify-start">
                              {streamingAnswer ? (
                                <div className="max-w-[92%] rounded-2xl rounded-tl-sm border border-border bg-card px-3 py-2.5">
                                  <HelpTopicBody body={displayedAnswer} />
                                </div>
                              ) : (
                                <div className="max-w-[92%] rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-muted-foreground">
                                  <p>{displayedSearching}</p>
                                  {/* Same gap as the Library's searching bubble: the typewriter
                                      finishes this line well before the first answer token
                                      arrives, so the mark keeps pulsing for the rest of the wait
                                      and is replaced the instant streamingAnswer is set, above. */}
                                  <BoardDriveLoader size={24} className="mt-2" />
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                        <div ref={bottomRef} />
                      </div>
                    </div>

                    <div className="shrink-0 border-t border-border px-5 pt-3.5">
                      {askComposer(false)}
                    </div>
                  </>
                )}

                {/* Pinned in both states: the videos are the other way to learn
                    the product, and the page they open tracks the gift card. */}
                <footer className={cn("shrink-0 px-5 pb-4", askResting ? "pt-3" : "pt-2.5")}>
                  <button
                    type="button"
                    onClick={() => {
                      closePanel();
                      router.push(`${prefix}/help`);
                    }}
                    className="flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-[13px] font-semibold transition-opacity hover:opacity-90"
                    style={{
                      background: "var(--brand-accent, #FFB92A)",
                      color: "var(--primary-900, #002045)",
                    }}
                  >
                    <CirclePlay className="size-4" strokeWidth={2} />
                    Watch help videos
                  </button>
                </footer>
              </>
            ) : showArticleBrowse ? (
              <>
                <header className="flex shrink-0 items-center gap-2 border-b border-border px-7 pt-5 pb-3.5">
                  <h2 className="flex-1 font-display text-[19px] font-extrabold tracking-tight text-foreground">
                    Help
                  </h2>
                  {tourButton}
                  {closeButton}
                </header>

                <div className="border-b border-border px-7 py-3">
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <Input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search help"
                      aria-label="Search help"
                      className="pl-9"
                    />
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-7 py-4">
                  {topics === null ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
                  ) : results.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                      {topics.length === 0
                        ? "No guides for your role yet. Use Tour this page for a walkthrough."
                        : `Nothing matches “${query}”.`}
                    </p>
                  ) : grouped ? (
                    <div className="space-y-5">
                      {grouped.showMe.length > 0 && (
                        <TopicSection label="Show me">{grouped.showMe.map(topicRow)}</TopicSection>
                      )}
                      {grouped.describe.length > 0 && (
                        <TopicSection label="Describe for me">
                          {grouped.describe.map(topicRow)}
                        </TopicSection>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {groupTopicsForBrowse(results).map((group) => (
                        <TopicSection key={group.label} label={group.label}>
                          {group.topics.map(topicRow)}
                        </TopicSection>
                      ))}
                    </div>
                  )}
                </div>

                <footer className="shrink-0 border-t border-border px-7 pt-3.5 pb-5">
                  <button
                    type="button"
                    onClick={() => {
                      closePanel();
                      router.push(`${prefix}/help`);
                    }}
                    className="text-sm text-muted-foreground transition-colors hover:text-foreground hover:underline"
                  >
                    Open the full help centre →
                  </button>
                </footer>
              </>
            ) : null}
          </motion.aside>
        )}
      </AnimatePresence>
      {videoTopic && (
        <HelpVideoDialog
          topicId={videoTopic.id}
          title={videoTopic.title}
          onClose={() => setVideoTopic(null)}
        />
      )}
    </div>
  );
}
