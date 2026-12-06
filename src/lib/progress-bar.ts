/**
 * Lets a click handler outside NavigationProgress (e.g. a dashboard tile →
 * edit) trigger the top progress bar immediately, instead of waiting on
 * NavigationProgress's own route-change detection.
 */

type ProgressStartOptions = {
  /** Keep the bar running until ContentReveal for this path. */
  awaitContentFor?: string;
};

type Listener = (opts?: ProgressStartOptions) => void;

const listeners = new Set<Listener>();

export function startProgress(opts?: ProgressStartOptions) {
  listeners.forEach((listener) => listener(opts));
}

export function subscribeProgressStart(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
