/**
 * Run an async action so that a second call while the first is still going is
 * refused rather than started.
 *
 * The guard is a plain variable, not React state, on purpose. A button that
 * disables itself from state is still clickable until the next render, so a
 * fast double-click (or Enter held down) gets two calls through — which for
 * "Generate podcast" is two paid AI jobs and for "Send sign-in link" is two
 * emails. A variable flips in the same tick as the first call.
 *
 * Framework-free so the rule can be tested without a renderer;
 * `useAsyncAction` is the React wrapper.
 */

export type FlightResult<R> =
  | { ran: false }
  | { ran: true; ok: true; value: R }
  | { ran: true; ok: false; error: string };

interface FlightHooks {
  /** Called once when a run begins (not for a refused call). */
  onStart?: () => void;
  /** Called once when a run ends, success or failure. */
  onEnd?: () => void;
  /** Shown when the action throws something with no message of its own. */
  fallbackMessage?: string;
}

export const DEFAULT_FAILURE_MESSAGE = "Something went wrong. Please try again.";

export function singleFlight<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  hooks: FlightHooks = {},
): (...args: A) => Promise<FlightResult<R>> {
  let inFlight = false;
  const fallback = hooks.fallbackMessage ?? DEFAULT_FAILURE_MESSAGE;

  return async (...args: A) => {
    if (inFlight) return { ran: false };
    inFlight = true;
    hooks.onStart?.();
    try {
      return { ran: true, ok: true, value: await action(...args) };
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : fallback;
      return { ran: true, ok: false, error: message };
    } finally {
      inFlight = false;
      hooks.onEnd?.();
    }
  };
}
