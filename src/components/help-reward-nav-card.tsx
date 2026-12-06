"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Gift } from "lucide-react";
import { cn } from "@/lib/utils";
import { createApi } from "@/lib/api-client";
import type { HelpVideoProgress } from "@/lib/help/reward-config";

/**
 * Fired on `window` by HelpVideoDialog whenever a start or finish is recorded,
 * carrying the server's updated progress, so this card moves without a reload.
 */
export const HELP_VIDEO_PROGRESS_EVENT = "help-video-progress";

/** Above this many videos per card, segments get too thin to read; use a bar. */
const MAX_SEGMENTS = 6;

/**
 * The sidebar's gift card nudge, under the user's name. Drawn only for a
 * superuser their district signed up for help-video gift cards while the
 * program is on — the server decides that (getProgress returns `reward: null`
 * for everyone else) — and only while another card can still be earned.
 * Only superusers can earn, so nobody else spends a request asking.
 */
export function HelpRewardNavCard({
  tenantSlug,
  isSuperuser,
  showFull,
}: {
  tenantSlug: string | null;
  isSuperuser: boolean;
  showFull: boolean;
}) {
  const [reward, setReward] = useState<HelpVideoProgress["reward"]>(null);

  useEffect(() => {
    if (!isSuperuser || !tenantSlug) return;
    let live = true;
    createApi(tenantSlug)
      .helpVideos.progress()
      .then((p) => live && setReward(p.reward))
      .catch(() => {});
    const onProgress = (e: Event) => {
      const p = (e as CustomEvent<HelpVideoProgress>).detail;
      if (p) setReward(p.reward);
    };
    window.addEventListener(HELP_VIDEO_PROGRESS_EVENT, onProgress);
    return () => {
      live = false;
      window.removeEventListener(HELP_VIDEO_PROGRESS_EVENT, onProgress);
    };
  }, [isSuperuser, tenantSlug]);

  if (!isSuperuser || !reward) return null;
  const needed = reward.threshold - reward.towardNext;
  if (reward.remainingUnwatched < needed) return null;

  const href = `/${tenantSlug}/help`;
  const label = "Watch Help Videos for a gift card";
  const accent = "var(--brand-accent, #FFB92A)";

  // Collapsed rail: just the gift, with the sentence as its name.
  if (!showFull) {
    return (
      <Link
        href={href}
        title={label}
        aria-label={label}
        className="mx-auto mt-1 flex size-10 items-center justify-center rounded-lg"
        style={{ background: "var(--primary-900)", color: accent }}
      >
        <Gift className="size-5" strokeWidth={2} />
      </Link>
    );
  }

  return (
    <Link
      href={href}
      className="mt-1 block rounded-xl px-3 py-3 text-white transition-opacity hover:opacity-95"
      style={{ background: "linear-gradient(135deg, var(--primary-900) 0%, var(--primary-700) 100%)" }}
    >
      <span className="flex items-start gap-2.5">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-lg"
          style={{ background: accent, color: "var(--primary-900)" }}
        >
          <Gift className="size-5" strokeWidth={2.25} />
        </span>
        <span className="min-w-0 text-[13px] font-semibold leading-snug">
          Watch Help Videos for a <span style={{ color: accent }}>gift card</span>
        </span>
      </span>

      <span className="mt-2.5 flex items-center gap-2">
        <span
          className="flex flex-1 gap-1"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={reward.threshold}
          aria-valuenow={reward.towardNext}
          aria-label="Videos toward your next gift card"
        >
          {reward.threshold <= MAX_SEGMENTS ? (
            Array.from({ length: reward.threshold }, (_, i) => (
              <span
                key={i}
                className={cn("h-1 flex-1 rounded-full", i >= reward.towardNext && "bg-white/25")}
                style={i < reward.towardNext ? { background: accent } : undefined}
              />
            ))
          ) : (
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
              <span
                className="block h-full rounded-full"
                style={{ width: `${(reward.towardNext / reward.threshold) * 100}%`, background: accent }}
              />
            </span>
          )}
        </span>
        <span className="shrink-0 text-[11px] text-white/75">
          {reward.towardNext} of {reward.threshold}
        </span>
      </span>
    </Link>
  );
}
