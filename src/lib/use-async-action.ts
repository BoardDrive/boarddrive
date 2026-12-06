"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { singleFlight, type FlightResult } from "@/lib/single-flight";

/**
 * The state a button needs while a click's work is running: `pending` for
 * `<Button loading>`, `error` to print next to it, and a `run` that refuses a
 * second click until the first has finished.
 *
 * ```tsx
 * const generate = useAsyncAction(async () => {
 *   const res = await fetch(url, { method: "POST" });
 *   if (!res.ok) throw new Error((await res.json()).error ?? "Generation failed");
 * });
 * <Button loading={generate.pending} onClick={() => void generate.run()}>Generate</Button>
 * {generate.error && <p role="alert">{generate.error}</p>}
 * ```
 *
 * The action reports failure by throwing; the thrown message becomes `error`.
 * `run` itself never rejects, so `onClick={() => void run()}` cannot raise an
 * unhandled rejection. `pending` and `error` clear/set around each run; they
 * also settle while the page is hidden, so a run that finished off-screen does
 * not leave the button spinning when the page is shown again.
 *
 * `options.fallbackMessage` is read when the first run starts.
 */
export function useAsyncAction<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  options: { fallbackMessage?: string } = {},
) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Always call the latest closure, so the stable runner below never captures
  // stale props or state.
  const actionRef = useRef(action);
  useEffect(() => {
    actionRef.current = action;
  });

  // No "still mounted?" guard on the updates below. A page left with
  // cacheComponents is hidden (React Activity), not unmounted, and its effects
  // are torn down while hidden — a guard read there dropped the `pending →
  // false` of a run that finished off-screen, so the button spun forever when
  // you came back. After a real unmount React ignores these updates anyway.
  // Created on the first run rather than during render, so no ref is touched
  // while rendering. One guard for the life of the component.
  const flightRef = useRef<ReturnType<typeof singleFlight<A, R>> | null>(null);
  const fallbackMessage = options.fallbackMessage;

  const run = useCallback(
    async (...args: A): Promise<FlightResult<R>> => {
      flightRef.current ??= singleFlight<A, R>((...a) => actionRef.current(...a), {
        fallbackMessage,
        onStart: () => {
          setPending(true);
          setError(null);
        },
        onEnd: () => {
          setPending(false);
        },
      });
      const result = await flightRef.current(...args);
      if (result.ran && !result.ok) setError(result.error);
      return result;
    },
    [fallbackMessage],
  );

  const clearError = useCallback(() => setError(null), []);

  return { run, pending, error, clearError };
}
