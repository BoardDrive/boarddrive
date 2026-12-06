"use client";

/**
 * How many findings a stored review still has waiting on someone.
 *
 * Drives the count pill on both editors' "AI Review" edge tab. Open findings
 * only: a pill that kept counting rows the reader had already ignored or
 * fixed would never go down, and the Ignored/Fixed tabs exist precisely so
 * that it does.
 *
 * Deliberately its own read rather than a value lifted out of either panel.
 * Both panels fetch the same row, but neither is mounted until its drawer has
 * been opened — and the whole job of the pill is to say there is something in
 * there BEFORE anyone opens it. One cheap GET on mount buys that.
 *
 * `bump` re-reads it. Callers pass the count of a run they just watched
 * finish, so the pill settles on the stored number without waiting for a
 * remount.
 */

import { useCallback, useEffect, useState } from "react";

interface StoredReview {
  content?: {
    findings?: { category?: string; scope?: Record<string, string>; fix?: { field?: string } }[];
  };
  acks?: { key?: string; resolution?: string; acknowledgedAt?: string }[];
  generatedAt?: string;
}

/** Mirrors ackKeyForFinding / minutesAckKey — the two agree by construction. */
function ackKeyOf(f: { category?: string; scope?: Record<string, string>; fix?: { field?: string } }): string {
  const scope = f.scope ?? {};
  const base = `${scope.itemId ?? scope.sectionId ?? "meeting"}:${f.category}`;
  return f.fix?.field ? `${base}:${f.fix.field}` : base;
}

/**
 * Mirrors resolveFindingStatus (ai-review-types.ts): an "ignored" ack always
 * counts as closed; a "fixed" one only counts as closed through the review it
 * was marked on — if the finding is back in a LATER review, the fix evidently
 * didn't take, so it counts as open again. Minutes-review acks carry no
 * `resolution` at all and fall back to "ignored" (unchanged behavior there).
 */
function countOpenFindings(data: StoredReview | null | undefined): number {
  if (!data?.content?.findings) return 0;
  const acks = data.acks ?? [];
  const generatedAt = data.generatedAt ?? "";
  return data.content.findings.filter((f) => {
    const ack = acks.find((a) => a.key === ackKeyOf(f));
    if (!ack) return true;
    if ((ack.resolution ?? "ignored") === "ignored") return false;
    return (ack.acknowledgedAt ?? "") < generatedAt;
  }).length;
}

export function useReviewFindingCount({
  meetingId,
  prefix,
  endpoint,
  enabled = true,
}: {
  meetingId: string;
  prefix: string;
  /** "feedback" for the agenda review, "minutes-review" for the minutes one. */
  endpoint: "feedback" | "minutes-review";
  enabled?: boolean;
}): { count: number; refresh: () => void } {
  const [count, setCount] = useState(0);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/${endpoint}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        // A 403 is a district without the capability and a 404 is a meeting
        // with no review — both mean "no pill", not an error worth surfacing
        // on a tab that is only ever decoration.
        if (!res.ok) return;
        const body = await res.json();
        if (!cancelled) setCount(countOpenFindings(body.data));
      } catch {
        // Same reasoning: the pill simply does not appear.
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [meetingId, prefix, endpoint, enabled, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { count, refresh };
}
