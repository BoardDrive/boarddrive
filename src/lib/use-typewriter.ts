"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Reveals `target` a few characters at a time rather than jumping straight to
 * it, so an answer that arrives over the network in bursty multi-word chunks
 * (or all at once, via a non-streaming fallback) reads as a smooth typewriter
 * instead of flashing whole chunks in. `target` is expected to only grow
 * within one run — a caller that wants to start over (a new question) just
 * changes `target` to something that isn't an extension of what's already
 * displayed, and the reveal resets on its own.
 *
 * Falls a little behind on purpose (that's the point), but if the backlog
 * grows large — the source finished generating well before the reveal caught
 * up — it steps forward faster so a long answer doesn't drag on for seconds
 * after it was actually ready.
 *
 * Shared by the help panel and the policy library's ask mode — both stream an
 * answer over SSE and want the same "typed out, not dumped in" feel.
 */
export function useTypewriter(target: string, intervalMs: number): string {
  const [displayed, setDisplayed] = useState("");
  const displayedRef = useRef("");
  const targetRef = useRef(target);

  useEffect(() => {
    targetRef.current = target;
    if (!target.startsWith(displayedRef.current)) {
      displayedRef.current = "";
      setDisplayed("");
    }
  }, [target]);

  useEffect(() => {
    const id = setInterval(() => {
      const current = displayedRef.current;
      const goal = targetRef.current;
      const backlog = goal.length - current.length;
      if (backlog <= 0) return;
      const step = Math.max(1, Math.ceil(backlog / 40));
      const next = goal.slice(0, current.length + step);
      displayedRef.current = next;
      setDisplayed(next);
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  return displayed;
}
