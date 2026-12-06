/**
 * Client fetch with a hard timeout.
 *
 * A request that never resolves (server not responding, stuck keep-alive
 * socket) will hold a browser connection open. Browsers cap connections per
 * host, so enough hung requests wedge the pool and a page refresh's requests
 * queue behind the dead ones — which is why a stuck page sometimes only
 * recovers after a full browser restart. Aborting after a bounded time turns a
 * hang into a normal failure the caller can retry or surface.
 */
/**
 * 30 seconds, not 10: long enough that a slow answer is never mistaken for a
 * hung one.
 *
 * The only callers are the two editors' data loads, and the slowest real
 * answer they get is a cold one — a cold proxy, then a cold function, then a
 * district database waking from suspend — which in production regularly took
 * just over ten seconds. At 10s the loader aborted that request moments before
 * it would have answered, waited out the retry backoff, and asked again, so a
 * ten-second load became a twelve-second one (the cluster of 10.9–12.8s editor
 * loads in the November 2026 Web Vitals). Aborting bought nothing: the retry
 * was only fast because the first request had already warmed everything.
 *
 * The bound still does its job. A request that truly never resolves is cut off
 * and retried; it just has to be silent for longer than any cold start.
 */
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

/** Resolved outcome of a loader fetch — lets callers tell apart 404/403 from a retryable error. */
export type LoadResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: "notfound" | "forbidden" | "error" };

/**
 * Fetch a JSON endpoint that returns `{ data }`, with an abort-on-timeout.
 *
 * - 404 → `{ ok: false, reason: "notfound" }` (caller should not retry)
 * - 401/403 → `{ ok: false, reason: "forbidden" }` (caller should not retry —
 *   the route's access gate said no; retrying can't change the answer)
 * - any other non-2xx / network error / timeout / parse error / missing data →
 *   `{ ok: false, reason: "error" }` (caller may retry)
 * - success → `{ ok: true, data }`
 */
export async function fetchDataWithTimeout<T>(
  url: string,
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<LoadResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 404) return { ok: false, reason: "notfound" };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: "forbidden" };
    }
    if (!res.ok) return { ok: false, reason: "error" };
    const json = await res.json();
    const data = (json?.data as T) ?? null;
    if (data === null) return { ok: false, reason: "error" };
    return { ok: true, data };
  } catch {
    // Network failure, abort/timeout, or malformed JSON.
    return { ok: false, reason: "error" };
  } finally {
    clearTimeout(timer);
  }
}

/** Backoff between auto-retries of a failed loader fetch (ms). Length = retry count. */
export const RETRY_BACKOFF_MS = [1_000, 2_000];

/**
 * Run a loader fetch, auto-retrying transient errors a few times with backoff.
 * Stops immediately on success, on `notfound`/`forbidden` (not transient), or
 * when `isCancelled()` reports the caller has unmounted/aborted.
 */
export async function loadWithRetry<T>(
  attempt: () => Promise<LoadResult<T>>,
  isCancelled: () => boolean = () => false,
  backoffMs: number[] = RETRY_BACKOFF_MS,
): Promise<LoadResult<T>> {
  let result = await attempt();
  for (let i = 0; i < backoffMs.length; i++) {
    if (result.ok || result.reason !== "error" || isCancelled()) return result;
    await new Promise((resolve) => setTimeout(resolve, backoffMs[i]));
    if (isCancelled()) return result;
    result = await attempt();
  }
  return result;
}
