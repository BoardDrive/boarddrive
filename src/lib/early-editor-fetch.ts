/**
 * The editors' data request, started from the document's first bytes.
 *
 * On a direct load of an editor URL (bookmark, refresh, an emailed link) the
 * browser has the address long before it has any of our code: the prerendered
 * shell arrives at once, but the editor's loader only runs after the app
 * chrome has streamed from the server and hydrated. Measured locally with
 * 200 ms of network latency, /edit-data left the browser ~700 ms after the
 * navigation began; on a cold start in production that gap is seconds. The
 * request does not depend on anything that happens in between.
 *
 * So the root document carries EARLY_EDITOR_FETCH_SCRIPT, a few lines of
 * inline script that read the URL and send the request immediately, leaving
 * the pending answer on `window`. The prefetch caches take it over when they
 * would otherwise have started the same request (takeEarlyEditorFetch), and
 * everything downstream is unchanged.
 *
 * Nothing about access moves: it is the same GET the loader would make, with
 * the same cookies, to a route that checks the session and the user's row in
 * the tenant database itself. A visitor who may not read it gets the 401/403
 * they would have got a moment later.
 *
 * The script must stay self-contained and tiny — it is in the static shell of
 * every page. It matches the same paths as parseEditorUrl (./editor-url.ts);
 * early-editor-fetch.test.ts runs it against that function so the two cannot
 * drift.
 */
import { DEFAULT_FETCH_TIMEOUT_MS, type LoadResult } from "@/lib/fetch-with-timeout";

const GLOBAL_KEY = "__bdEarlyEdit";

type EarlyAnswer = { status: number; json?: { data?: unknown } } | null;
type EarlyFetch = { url: string; at: number; answer: Promise<EarlyAnswer> };

export const EARLY_EDITOR_FETCH_SCRIPT = `(function(){try{var m=/^\\/([a-z0-9][a-z0-9-]*)\\/meetings\\/([^/]+)\\/(?:edit|items\\/([^/]+))\\/?$/.exec(location.pathname);if(!m||m[1]==="demo")return;var u="/"+m[1]+"/api/meetings/"+m[2]+(m[3]?"/items/"+m[3]:"")+"/edit-data";window.${GLOBAL_KEY}={url:u,at:Date.now(),answer:fetch(u).then(function(r){return r.ok?r.json().then(function(j){return{status:r.status,json:j}}):{status:r.status}}).catch(function(){return null})}}catch(e){}})()`;

/**
 * Take over the early request for `url`, if the document started one. Once
 * only: the answer describes the moment the page loaded and must not serve a
 * later visit. Resolves null when the request failed outright (network), so
 * the caller falls back to its own fetch with its own timeout and retries.
 */
export function takeEarlyEditorFetch<T>(
  url: string,
): { startedAt: number; result: Promise<LoadResult<T> | null> } | null {
  if (typeof window === "undefined") return null;
  const holder = window as unknown as Record<string, EarlyFetch | undefined>;
  const early = holder[GLOBAL_KEY];
  if (!early) return null;
  // Whatever it was for, it is spent: an early request for another URL is
  // never going to be asked for.
  delete holder[GLOBAL_KEY];
  if (early.url !== url) return null;
  // The inline script sets no timeout of its own. Bound it like any other
  // editor load, so a request that never answers becomes the caller's retry.
  const bounded = Promise.race([
    early.answer,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), DEFAULT_FETCH_TIMEOUT_MS)),
  ]);
  const result = bounded.then((answer): LoadResult<T> | null => {
    if (!answer) return null;
    if (answer.status === 404) return { ok: false, reason: "notfound" };
    if (answer.status === 401 || answer.status === 403) return { ok: false, reason: "forbidden" };
    const data = (answer.json?.data as T | undefined) ?? null;
    // Anything else that is not a usable payload: let the caller ask again.
    if (answer.status !== 200 || data === null) return null;
    return { ok: true, data };
  });
  return { startedAt: early.at, result };
}
