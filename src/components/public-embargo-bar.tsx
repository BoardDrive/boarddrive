"use client";

import { useCallback, useEffect, useState } from "react";
import { publicReleaseCountdown } from "@/lib/public-visibility";
import { useRole } from "@/lib/role-context";
import { cn } from "@/lib/utils";

/**
 * Returns a function giving the "46 hours" / "4 days" a signed-in user should
 * see under a published meeting whose public-view delay has not yet elapsed, or
 * null. Public visitors get null always: the bar is about what they cannot see.
 *
 * The clock starts unset and is filled after mount, so the server render and
 * first client render agree (no bar), and it ticks each minute so the count
 * stays honest on a page left open.
 */
export function usePublicEmbargo() {
  const { user, publicViewDelayHours, timeZone } = useRole();
  const [now, setNow] = useState<number | null>(null);
  const signedIn = !!user;

  useEffect(() => {
    if (!signedIn || !publicViewDelayHours) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [signedIn, publicViewDelayHours]);

  return useCallback(
    (meeting: { status: string; date: string; time: string }) =>
      signedIn && now !== null
        ? publicReleaseCountdown(meeting, publicViewDelayHours, timeZone, now)
        : null,
    [signedIn, now, publicViewDelayHours, timeZone],
  );
}

/**
 * Strip tucked UNDER a published meeting tile while the public embargo still
 * holds, so it reads as peeking out from beneath the tile.
 *
 * The caller renders it as the tile's next sibling, inside a transparent
 * wrapper, and gives the tile `relative z-10` so the tile paints over it. The
 * bar slides up behind the tile by OVERLAP (negative top margin, matching top
 * padding), which hides its top edge and lets the tile's own shadow fall on it.
 * Only the part below the tile's bottom edge shows.
 *
 * On desktop it starts after the 104px date column, so it is as wide as the
 * tile's white section and the corner under the date is just the page. `radius`
 * must match the tile's own corner radius (`rounded-b-lg` / `rounded-b-xl`).
 */
export function PublicEmbargoBar({
  countdown,
  radius,
  className,
}: {
  countdown: string;
  radius: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "relative z-0 -mt-3 pt-3 shadow-(--shadow-sm) md:ml-[104px]",
        radius,
        className,
      )}
      style={{ background: "var(--embargo-bar)" }}
    >
      <EmbargoLine countdown={countdown} />
    </div>
  );
}

/** The countdown line itself — shared with the published notice's header. */
function EmbargoLine({ countdown }: { countdown: string }) {
  return (
    <div className="flex min-h-7 items-center justify-center px-4 py-1 text-center text-xs font-bold uppercase leading-tight tracking-[0.08em] text-white tabular-nums">
      Published — available to the public in {countdown}
    </div>
  );
}

/**
 * The same countdown as a header strip, for the editors: it sits on top of
 * the light green "agenda is locked" notice and is joined to it
 * (`PublishedFreezeBanner`'s `countdown`), where the dashboard tucks it under
 * the meeting tile instead.
 */
export function PublicEmbargoHeader({ countdown }: { countdown: string }) {
  return (
    <div role="status" style={{ background: "var(--embargo-bar)" }}>
      <EmbargoLine countdown={countdown} />
    </div>
  );
}
