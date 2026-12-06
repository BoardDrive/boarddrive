"use client";

/**
 * The AI Minutes Review's data layer — loading, running, and acknowledging.
 *
 * Hoisted into `minutes-editor-switch.tsx` beside `useMinutesData` for the
 * same reason that hook is: a run takes minutes, and a secretary who flips
 * Form / Paper mid-run must not lose it. Both editors' drawers read this one
 * instance, so the review survives the switch the way an in-flight autosave
 * does.
 *
 * Unlike the agenda review this does NOT need a root-level provider. That one
 * outlives its page because the reader navigates from the meeting editor into
 * individual item pages while it runs; this one lives on a single route with
 * no such journey, and the panel is a drawer on that route rather than a
 * fixture of the shell.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { readSseFrames } from "@/lib/sse-frames";
import {
  minutesAckKey,
  type MinutesFinding,
  type MinutesReviewAck,
  type MinutesReviewResponse,
} from "@/lib/minutes-review-types";

export interface MinutesReviewState {
  /** The stored review, or the provisional one a run is streaming into. */
  data: MinutesReviewResponse | null;
  /** The initial GET is in flight. */
  loading: boolean;
  /** A run is in flight. */
  generating: boolean;
  /** Findings this run has produced so far, for the progress line. */
  streamedCount: number;
  error: string | null;
  /** Start (or re-run) the review. No-op while one is already running. */
  run: () => void;
  /**
   * Mark a finding seen, or restore it. The change shows at once; if the server
   * refuses it the screen is put back and the promise resolves to the reason
   * (null when it was saved), so the caller can print it on that finding.
   */
  toggleAck: (finding: MinutesFinding, acknowledged: boolean) => Promise<string | null>;
  /**
   * Fetch the stored review the first time the AI Review drawer opens.
   * Mount no longer prefetches — that competed with first-paint minutes.
   */
  ensureLoaded: () => void;
}

/** Provisional response wrapping the findings received so far. */
function partialResponse(
  meetingId: string,
  findings: MinutesFinding[],
  acks: MinutesReviewAck[],
): MinutesReviewResponse {
  return {
    meetingId,
    content: { summary: "", findings },
    acks,
    model: null,
    generatedAt: "",
  };
}

export function useMinutesReview({
  meetingId,
  prefix,
  enabled,
}: {
  meetingId: string;
  prefix: string;
  /** District capability. Off means never fetch and never offer the tab. */
  enabled: boolean;
}): MinutesReviewState {
  const [data, setData] = useState<MinutesReviewResponse | null>(null);
  // Not loading until the drawer asks — see ensureLoaded.
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [streamedCount, setStreamedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadedRef = useRef(false);
  const loadingRef = useRef(false);

  // Abort an in-flight run on unmount — leaving the page mid-stream would
  // otherwise setState on an unmounted tree. The generation itself continues
  // server-side and its result is stored, so the next open picks it up.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      loadAbortRef.current?.abort();
    };
  }, []);

  // Meeting change resets the deferred-load gate.
  useEffect(() => {
    loadedRef.current = false;
    loadingRef.current = false;
    setData(null);
    setError(null);
    setLoading(false);
  }, [meetingId, prefix, enabled]);

  const ensureLoaded = useCallback(() => {
    if (!enabled || loadedRef.current || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-review`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        const body = await res.json();
        if (!controller.signal.aborted) {
          setData(body.data ?? null);
          loadedRef.current = true;
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Could not load the review");
        }
      } finally {
        loadingRef.current = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
  }, [enabled, meetingId, prefix]);

  /**
   * Acknowledged findings from the review that was on screen when a run
   * started. The stream replaces `content.findings` wholesale as soon as the
   * first finding lands, and acks live outside the generated content and
   * survive the upsert — so without holding these the Seen tab would empty
   * itself for the length of every run. A held row the new review does not
   * re-find falls away when the server's set arrives, which is the honest
   * outcome and a smaller jolt than blanking the tab up front.
   */
  const carriedAcked = useRef<MinutesFinding[]>([]);

  const run = useCallback(() => {
    if (!enabled || generating) return;
    // A run produces the review; treat the store as loaded so a later drawer
    // open does not race a GET against the in-flight POST.
    loadedRef.current = true;

    const acked = new Set((data?.acks ?? []).map((a) => a.key));
    carriedAcked.current = (data?.content.findings ?? []).filter((f) =>
      acked.has(minutesAckKey(f)),
    );

    setError(null);
    setGenerating(true);
    setStreamedCount(0);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      setError(message);
      setGenerating(false);
    };

    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-review`, {
          method: "POST",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          fail(body.error ?? `Request failed (${res.status})`);
          return;
        }

        const streaming =
          res.body != null &&
          (res.headers.get("content-type") ?? "").includes("text/event-stream");

        if (!streaming) {
          const body = await res.json();
          if (controller.signal.aborted) return;
          setData(body.data ?? null);
          setGenerating(false);
          return;
        }

        const findings: MinutesFinding[] = [];
        let acks: MinutesReviewAck[] = [];
        let settled = false;

        for await (const frame of readSseFrames(res.body!)) {
          if (controller.signal.aborted) return;
          if (frame.event === "start") {
            acks = (frame.data as { acks?: MinutesReviewAck[] }).acks ?? [];
          } else if (frame.event === "finding") {
            findings.push(frame.data as MinutesFinding);
            setStreamedCount(findings.length);
            const held = carriedAcked.current.filter(
              (f) => !findings.some((n) => minutesAckKey(n) === minutesAckKey(f)),
            );
            setData((prev) =>
              partialResponse(meetingId, [...held, ...findings], prev?.acks ?? acks),
            );
          } else if (frame.event === "done") {
            settled = true;
            setData((frame.data as { data?: MinutesReviewResponse }).data ?? null);
            setGenerating(false);
          } else if (frame.event === "error") {
            settled = true;
            fail(
              (frame.data as { error?: string }).error ?? "Could not check the draft minutes",
            );
          }
        }

        // The stream ended without saying how it went — the function was
        // killed, or the connection dropped. Whatever partial list is on
        // screen was never saved, so this is a failure, not a result.
        if (!settled && !controller.signal.aborted) {
          fail("The review stopped before it finished. Please try again.");
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        fail(err instanceof Error ? err.message : "Could not check the draft minutes");
      } finally {
        carriedAcked.current = [];
      }
    })();
  }, [enabled, generating, data, meetingId, prefix]);

  // Ack keys with a write in flight. A second click on the same finding before
  // the first answers would send two PATCHes that can land in either order.
  const ackInFlight = useRef(new Set<string>());

  const toggleAck = useCallback(
    async (finding: MinutesFinding, acknowledged: boolean): Promise<string | null> => {
      const key = minutesAckKey(finding);
      if (ackInFlight.current.has(key)) return null;
      ackInFlight.current.add(key);
      // What the screen showed before, so a failed write can put it back.
      let previousAck: MinutesReviewAck | undefined;
      // Optimistic; reconciled with the server's list below.
      setData((prev) => {
        if (!prev) return prev;
        previousAck = (prev.acks ?? []).find((a) => a.key === key);
        const without = (prev.acks ?? []).filter((a) => a.key !== key);
        return {
          ...prev,
          acks: acknowledged
            ? [
                ...without,
                {
                  key,
                  title: finding.title,
                  severity: finding.severity,
                  acknowledgedAt: new Date().toISOString(),
                },
              ]
            : without,
        };
      });

      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-review`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            key,
            title: finding.title,
            severity: finding.severity,
            acknowledged,
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        const body = await res.json();
        setData((prev) => (prev ? { ...prev, acks: body.acks ?? [] } : prev));
        return null;
      } catch (err) {
        console.error("[/api/meetings/minutes-review] acknowledge failed:", err);
        const restored = previousAck;
        setData((prev) => {
          if (!prev) return prev;
          const without = (prev.acks ?? []).filter((a) => a.key !== key);
          return { ...prev, acks: restored ? [...without, restored] : without };
        });
        return err instanceof Error && err.message
          ? err.message
          : "Could not update the acknowledgement";
      } finally {
        ackInFlight.current.delete(key);
      }
    },
    [meetingId, prefix],
  );

  return { data, loading, generating, streamedCount, error, run, toggleAck, ensureLoaded };
}
