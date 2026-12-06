"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  Check,
  CircleCheck,
  CirclePlay,
  Gift,
  Search,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { HelpTopic } from "@/lib/help/types";
import { rankHelpTopics } from "@/lib/help/search";
import { groupTopicsForBrowse } from "@/lib/help/registry";
import { guideVideoSeconds } from "@/lib/help/guides";
import type { Role } from "@/lib/types";
import { HelpVideoDialog } from "@/components/help-video-dialog";
import EditorHeader from "@/components/editor-header";
import { createApi } from "@/lib/api-client";
import { useRole } from "@/lib/role-context";
import type { HelpVideoProgress } from "@/lib/help/reward-config";

/**
 * Tabs on the video list. The corpus has finer groups than a row of tabs can
 * hold, so the three about building an agenda share one; a group not named
 * here gets a tab of its own, under its own label.
 */
const TAB_FOR_GROUP: Record<string, string> = {
  "Agenda & meetings": "Agenda & meetings",
  "Items & attachments": "Agenda & meetings",
  "Printing & packets": "Agenda & meetings",
  Minutes: "Minutes",
  "AI tools": "AI tools",
  "Users & access": "People and roles",
};

const noSubscribe = () => () => {};

/** Tab order: what people look for first. Unlisted tabs follow in corpus order. */
const TAB_ORDER = ["Agenda & meetings", "Minutes", "AI tools", "People and roles"];

function formatDuration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function HelpClient({
  topics,
  prefix,
}: {
  topics: HelpTopic[];
  prefix: string;
  role: Role;
}) {
  const router = useRouter();
  const { tenantSlug } = useRole();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<string | null>(null);
  const [hideWatched, setHideWatched] = useState(false);
  const [videoTopic, setVideoTopic] = useState<HelpTopic | null>(null);
  const [progress, setProgress] = useState<HelpVideoProgress | null>(null);
  // Whether there is somewhere in this tab to go back to — a page opened from
  // a bookmark would otherwise leave the app.
  const canGoBack = useSyncExternalStore(
    noSubscribe,
    () => window.history.length > 1,
    () => false
  );

  useEffect(() => {
    createApi(tenantSlug)
      .helpVideos.progress()
      .then(setProgress)
      .catch(() => {});
  }, [tenantSlug]);

  const watched = useMemo(() => new Set(progress?.watchedKeys ?? []), [progress]);

  // One row per video: the first topic that plays it, in the corpus's order,
  // tagged with the tab its group belongs to.
  const videos = useMemo(() => {
    // The groups hold the registry's own topic objects; `hasVideo` is stamped
    // on the server's copies, so read each topic back from those.
    const byId = new Map(topics.map((t) => [t.id, t]));
    const seen = new Set<string>();
    const rows: { topic: HelpTopic; tab: string }[] = [];
    for (const group of groupTopicsForBrowse(topics)) {
      for (const registryTopic of group.topics) {
        const t = byId.get(registryTopic.id);
        if (!t?.guide || !t.hasVideo || seen.has(t.guide)) continue;
        seen.add(t.guide);
        rows.push({ topic: t, tab: TAB_FOR_GROUP[group.label] ?? group.label });
      }
    }
    return rows;
  }, [topics]);

  const tabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of videos) counts.set(v.tab, (counts.get(v.tab) ?? 0) + 1);
    const rank = (label: string) => {
      const i = TAB_ORDER.indexOf(label);
      return i === -1 ? TAB_ORDER.length : i;
    };
    return [...counts]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => rank(a.label) - rank(b.label));
  }, [videos]);
  const activeTab = tab && tabs.some((t) => t.label === tab) ? tab : (tabs[0]?.label ?? null);

  const isWatched = (topic: HelpTopic) => !!topic.guide && watched.has(topic.guide);
  const watchedCount = videos.filter((v) => isWatched(v.topic)).length;

  // Searching looks across every tab, ranked; browsing shows the open tab in
  // the corpus's order.
  const searching = query.trim().length > 0;
  const shown = useMemo(() => {
    const list = searching
      ? rankHelpTopics(
          videos.map((v) => v.topic),
          query
        )
      : videos.filter((v) => v.tab === activeTab).map((v) => v.topic);
    return hideWatched ? list.filter((t) => !(t.guide && watched.has(t.guide))) : list;
  }, [searching, videos, query, activeTab, hideWatched, watched]);

  if (videos.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center">
        <BookOpen className="mx-auto mb-4 size-8 text-muted-foreground" strokeWidth={1.5} />
        <h1 className="text-xl font-semibold text-foreground">Help videos are on their way</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          We haven&apos;t recorded the videos for your role yet. In the meantime, use{" "}
          <strong className="font-semibold text-foreground">Help</strong> in the sidebar for a
          walkthrough of the page you&apos;re on, or ask your district administrator.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 pb-6 md:px-8 md:pb-8">
      {/* The editors' header: back and close both leave, to wherever the
          person came from — or the dashboard when they opened this page
          directly and there is nothing in the tab to go back to. */}
      <EditorHeader
        className="mb-5"
        title="Help videos"
        backLabel="Back"
        closeLabel="Close help videos"
        onLeave={() => (canGoBack ? router.back() : router.push(`${prefix}/dashboard`))}
        bleedClass="-mx-4 px-4 md:-mx-8 md:px-8"
      />

      {progress?.reward && (
        <RewardBanner reward={progress.reward} />
      )}

      <div className="mx-auto mb-8 w-full max-w-3xl">
        <label
          htmlFor="help-video-search"
          className="mb-3 block text-center font-display text-2xl font-bold tracking-tight text-foreground"
        >
          What do you want to learn?
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
          <Input
            id="help-video-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search videos — try “publish”, “private”, or “packet”"
            className="h-16 rounded-2xl bg-card pl-14 text-lg shadow-sm md:text-lg"
          />
        </div>
      </div>

      <section className="rounded-2xl border border-border bg-card p-5 md:p-7">
        <div>
          <h2 className="font-display text-xl font-bold text-foreground">All videos</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {videos.length} videos · {watchedCount} watched
          </p>
        </div>

        <div className="mt-5 flex flex-col-reverse gap-3 border-b border-border md:flex-row md:items-end md:justify-between">
          <div role="tablist" aria-label="Video topics" className="-mb-px flex flex-wrap">
            {tabs.map((t) => {
              const selected = !searching && t.label === activeTab;
              return (
                <button
                  key={t.label}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setTab(t.label);
                    setQuery("");
                  }}
                  className={cn(
                    "inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold uppercase tracking-wide transition-colors",
                    selected
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t.label}
                  <span className="rounded-full bg-muted px-1.5 text-[11px] font-semibold text-muted-foreground">
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>
          <label className="flex cursor-pointer items-center gap-2 pb-2.5 text-sm text-muted-foreground">
            <button
              type="button"
              role="switch"
              aria-checked={hideWatched}
              onClick={() => setHideWatched((v) => !v)}
              className={cn(
                "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                hideWatched ? "bg-primary" : "bg-muted"
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 size-4 rounded-full bg-card shadow transition-transform",
                  hideWatched && "translate-x-4"
                )}
              />
            </button>
            Hide videos I&apos;ve watched
          </label>
        </div>

        {shown.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {searching
              ? `No video matches “${query}”. Try a different word, or clear the search.`
              : "You've watched every video here."}
          </p>
        ) : (
          <ul className="mt-2 gap-x-10 md:columns-2">
            {shown.map((topic) => {
              const done = isWatched(topic);
              const seconds = guideVideoSeconds(topic.guide!);
              return (
                <li key={topic.guide} className="break-inside-avoid border-b border-border-light">
                  <button
                    type="button"
                    onClick={() => setVideoTopic(topic)}
                    className="flex w-full items-center gap-3 py-3 text-left transition-colors hover:text-primary"
                  >
                    {done ? (
                      <CircleCheck className="size-4 shrink-0 text-success" strokeWidth={2} />
                    ) : (
                      <CirclePlay className="size-4 shrink-0 text-foreground" strokeWidth={2} />
                    )}
                    <span
                      className={cn("min-w-0 flex-1 text-[15px]", done ? "text-muted-foreground" : "text-foreground")}
                    >
                      {topic.title}
                    </span>
                    {done && <span className="text-xs font-semibold text-success">Watched</span>}
                    {seconds !== null && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                        {formatDuration(seconds)}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

      </section>

      {videoTopic && (
        <HelpVideoDialog
          topicId={videoTopic.id}
          title={videoTopic.title}
          onClose={() => setVideoTopic(null)}
          onProgress={setProgress}
        />
      )}
    </div>
  );
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;

/** Above this many videos per card, a row of numbered steps no longer fits. */
const MAX_STEPS = 6;

/**
 * "My help videos" — shown only to a superuser their district signed up for
 * help-video gift cards, while the program is on (the server decides; see
 * getProgress in src/lib/help/rewards.ts).
 */
function RewardBanner({ reward }: { reward: NonNullable<HelpVideoProgress["reward"]> }) {
  const needed = reward.threshold - reward.towardNext;
  const outOfVideos = reward.remainingUnwatched < needed;
  const amount = dollars(reward.amountCents);
  const toGo = `${needed} video${needed === 1 ? "" : "s"} to go`;

  return (
    <section
      className="relative mb-6 overflow-hidden rounded-2xl p-6 text-white md:p-8"
      style={{ background: "linear-gradient(110deg, var(--primary-900) 0%, var(--primary-700) 100%)" }}
    >
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-extrabold tracking-tight md:text-[28px]">
            {outOfVideos ? (
              "You've watched nearly everything"
            ) : (
              <>
                {needed} more video{needed === 1 ? "" : "s"} to your next{" "}
                <span style={{ color: "var(--brand-accent, #FFB92A)" }}>{amount} gift card</span>
              </>
            )}
          </h2>
          <p className="mt-1 text-sm text-white/80">
            {outOfVideos
              ? "No more gift cards until new videos are added."
              : `Earn a ${amount} gift card for every ${reward.threshold} videos you watch to the end. Each video counts once.`}
          </p>
          {!outOfVideos && <RewardSteps threshold={reward.threshold} done={reward.towardNext} amount={amount} />}
        </div>

        {/* The card on offer next; none when too few unwatched videos remain to earn one. */}
        {!outOfVideos && (
          <GiftCardFace
            amount={amount}
            caption={reward.cards.length > 0 ? "Your next gift card" : "Your first gift card"}
            status={toGo}
          />
        )}
      </div>
    </section>
  );
}

function RewardSteps({ threshold, done, amount }: { threshold: number; done: number; amount: string }) {
  const accent = "var(--brand-accent, #FFB92A)";
  if (threshold > MAX_STEPS) {
    return (
      <div className="mt-4 max-w-md">
        <div
          className="h-2 overflow-hidden rounded-full bg-white/20"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={threshold}
          aria-valuenow={done}
        >
          <div className="h-full transition-all" style={{ width: `${(done / threshold) * 100}%`, background: accent }} />
        </div>
        <p className="mt-1.5 text-xs text-white/75">
          {done} of {threshold} toward your next gift card
        </p>
      </div>
    );
  }
  return (
    <ol className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-2" aria-label={`${done} of ${threshold} toward your next gift card`}>
      {Array.from({ length: threshold }, (_, i) => {
        const complete = i < done;
        return (
          <li key={i} className="flex items-center gap-2.5">
            <span className="flex items-center gap-2 text-[13px] font-semibold">
              <span
                className={cn(
                  "flex size-7 items-center justify-center rounded-full border-2 text-xs font-bold",
                  complete ? "border-transparent text-[var(--primary-900)]" : "border-white/40 text-white"
                )}
                style={complete ? { background: accent } : undefined}
              >
                {complete ? <Check className="size-4" strokeWidth={3} /> : i + 1}
              </span>
              <span className={complete ? "text-white" : "text-white/80"}>Video {i + 1}</span>
            </span>
            <span className="hidden h-px w-8 bg-white/30 sm:block" aria-hidden />
          </li>
        );
      })}
      <li className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: accent }}>
        <span
          className="flex size-7 items-center justify-center rounded-full border-2"
          style={{ borderColor: accent }}
        >
          <Gift className="size-3.5" strokeWidth={2} />
        </span>
        {amount}
      </li>
    </ol>
  );
}

/** The next card to earn, drawn as a card. */
function GiftCardFace({
  amount,
  caption,
  status,
}: {
  amount: string;
  caption: string;
  status: string;
}) {
  return (
    <div
      className="w-full max-w-[17rem] shrink-0 rotate-[-3deg] rounded-xl p-5 shadow-lg"
      style={{
        background:
          "linear-gradient(135deg, color-mix(in srgb, var(--brand-accent, #FFB92A) 60%, white) 0%, var(--brand-accent, #FFB92A) 55%, color-mix(in srgb, var(--brand-accent, #FFB92A) 85%, black) 100%)",
        color: "var(--primary-950, #001030)",
      }}
    >
      <div className="flex items-start justify-between">
        <span className="text-sm font-bold">BoardDrive</span>
        <span className="font-display text-2xl font-extrabold">{amount}</span>
      </div>
      <div className="mt-5 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold">{caption}</p>
          <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-semibold">
            <CirclePlay className="size-3" strokeWidth={2.25} />
            {status}
          </p>
        </div>
        {/* Same 3D mark as the sidebar (src/components/nav-bar.tsx). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/boarddrive-mark-3d.png" alt="" className="h-14 w-auto shrink-0 object-contain" />
      </div>
    </div>
  );
}
