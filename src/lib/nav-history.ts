"use client";

/**
 * The page the user was on before the one they're on now.
 *
 * Exists so a screen can offer a Back that returns to whatever actually led
 * there. The agenda viewer is reachable from the dashboard, the archive, the
 * meeting editor and the item editor, and wiring each of those to announce
 * itself means every future entry point has to remember to do the same — the
 * one that forgets is a Back button that silently lies. Recording the path
 * centrally, once per navigation, covers entry points nobody has written yet.
 *
 * `sessionStorage`, not a query parameter: a `?from=` would survive a reload
 * and a bookmark, and would send every later Back to a stale page.
 *
 * Deliberately NOT `router.back()`: the viewer is a normal Link target, so for
 * a cold open, a pasted URL or an anonymous visitor the history stack behind it
 * can be empty or belong to another site entirely.
 */

import { isSameOriginPath } from "./safe-redirect";

const KEY = "bd-nav-history";

interface Entry {
  prev: string | null;
  current: string | null;
}

function read(): Entry {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return { prev: null, current: null };
    const parsed = JSON.parse(raw) as Partial<Entry>;
    return {
      prev: typeof parsed.prev === "string" ? parsed.prev : null,
      current: typeof parsed.current === "string" ? parsed.current : null,
    };
  } catch {
    return { prev: null, current: null };
  }
}

/** Called once per navigation by the app-wide tracker. */
export function recordPath(pathname: string): void {
  try {
    const { current } = read();
    // A search-param-only change re-fires the effect on the same page; shifting
    // there would make Back return to the page you are already looking at.
    if (current === pathname) return;
    sessionStorage.setItem(KEY, JSON.stringify({ prev: current, current: pathname }));
  } catch {
    // Non-fatal: callers fall back to their own default destination.
  }
}

/**
 * Where `pathname` was reached from, or null.
 *
 * Reads BOTH slots on purpose. React runs child effects before parent ones, so
 * a page asking this question during its own mount may run before or after the
 * tracker in the layout above it has recorded the arrival — and the answer
 * lives in a different slot in each case. Deriving it from the pair makes the
 * result independent of that ordering instead of quietly correct only today.
 */
export function previousPath(pathname: string): string | null {
  const { prev, current } = read();
  // Tracker hasn't recorded this arrival yet — `current` is still where we came from.
  if (current && current !== pathname) return current;
  // Tracker already ran, so the origin has shifted into `prev`.
  return prev;
}

/**
 * `value` is safe to navigate to as an in-app path.
 *
 * sessionStorage is writable by anything running on the page, so this is
 * treated as untrusted input rather than as something we wrote: a
 * protocol-relative "//evil.example" is a valid-looking href that leaves the
 * site, which is an open redirect dressed as a Back button.
 */
export function isSafeInternalPath(value: string | null): value is string {
  return isSameOriginPath(value);
}
