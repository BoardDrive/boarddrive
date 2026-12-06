import { DEMO_SLUG } from "./constants";

/**
 * The demo's one answer to "you pressed something the demo doesn't have".
 *
 * Two kinds of dead end reach a visitor, and both raise the same dialog
 * (rendered by DemoChrome) instead of the mix of nothing-happens, an inline
 * error, and a separate "isn't in the demo" page they used to get:
 *
 *  - `server`: an action that needs a server — publishing, uploads, PDFs, AI.
 *    The shim raises these when its route table answers `demo-locked`.
 *  - `elsewhere`: a way to another part of the product — the dashboard, the
 *    archive, settings, minutes. The sidebar, DemoChrome's link guard and the
 *    catch-all page raise these.
 *
 * A notice raised before the dialog has subscribed (a cold load of a
 * catch-all URL, whose page effect runs before the layout's) is held and
 * handed to the first subscriber rather than dropped.
 */

export type DemoNoticeKind = "server" | "elsewhere";

export interface DemoNotice {
  kind: DemoNoticeKind;
  /** What the visitor reached for, as a sentence subject: "The dashboard". */
  feature: string;
}

type Listener = (notice: DemoNotice) => void;

const listeners = new Set<Listener>();
let pending: DemoNotice | null = null;

export function onDemoNotice(fn: Listener): () => void {
  listeners.add(fn);
  if (pending) {
    const held = pending;
    pending = null;
    fn(held);
  }
  return () => listeners.delete(fn);
}

export function showDemoNotice(notice: DemoNotice): void {
  if (listeners.size === 0) {
    pending = notice;
    return;
  }
  listeners.forEach((fn) => fn(notice));
}

/* ------------------------------------------------------------------ */
/*  Which URLs the demo actually has                                   */
/* ------------------------------------------------------------------ */

const DEMO_ROUTES = [
  /^\/demo\/?$/,
  /^\/demo\/meetings\/[^/]+\/?$/,
  /^\/demo\/meetings\/[^/]+\/edit\/?$/,
  /^\/demo\/meetings\/[^/]+\/items\/[^/]+\/?$/,
];

/** Pages outside /demo a visitor may leave for on purpose. */
const EXITS = new Set(["/", "/signup"]);

/** Whether `pathname` is one of the pages the demo renders. */
export function isDemoRoute(pathname: string): boolean {
  return DEMO_ROUTES.some((re) => re.test(pathname));
}

/** Whether following a link to `pathname` leaves the visitor somewhere real. */
export function isDemoReachable(pathname: string): boolean {
  return isDemoRoute(pathname) || EXITS.has(pathname);
}

/** The meeting id in a demo meeting route, or null. */
export function demoRouteMeetingId(pathname: string): string | null {
  return pathname.match(/^\/demo\/meetings\/([^/]+)/)?.[1] ?? null;
}

/**
 * Names the part of the product a dead-end URL points at, for the dialog's
 * title. Matched on the path with any `/demo` prefix removed, so it reads the
 * same for `/demo/dashboard` and a bare `/dashboard`.
 */
export function demoFeatureForPath(pathname: string): string {
  const path = pathname.startsWith(`/${DEMO_SLUG}/`)
    ? pathname.slice(DEMO_SLUG.length + 1)
    : pathname;
  const rules: [RegExp, string][] = [
    [/^\/dashboard/, "The dashboard"],
    [/^\/archive/, "The archive"],
    [/^\/(admin|settings)/, "District settings"],
    [/^\/help/, "Help"],
    [/^\/policies/, "The policy library"],
    [/\/minutes/, "Minutes"],
    [/\/summary-maker/, "AI Summary Maker"],
    [/\/podcast/, "Podcast Briefing"],
    [/\/quality-review/, "Quality Review"],
  ];
  return rules.find(([re]) => re.test(path))?.[1] ?? "That page";
}

/* ------------------------------------------------------------------ */
/*  Where to put the visitor back                                      */
/* ------------------------------------------------------------------ */

let lastRoute: string | null = null;

/** DemoChrome records every demo page the visitor actually lands on. */
export function rememberDemoRoute(pathname: string): void {
  if (isDemoRoute(pathname)) lastRoute = pathname;
}

/** The demo page the visitor was last on, or null on a cold load. */
export function lastDemoRoute(): string | null {
  return lastRoute;
}
