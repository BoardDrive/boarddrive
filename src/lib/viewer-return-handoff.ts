"use client";

/**
 * One-shot note from the meeting/item editor into the agenda viewer: where
 * the sidebar Back button should return.
 *
 * View is a normal Link to `/meetings/:id`, so the browser history stack is
 * not a reliable "previous editor page" — especially after jumping between
 * items, or when the viewer was opened from the dashboard. Stashing the path
 * we left (edit or a specific item) lets Back reopen that page instead of
 * always dumping to the dashboard.
 *
 * `sessionStorage`, not a query parameter: a `?from=` in the URL would survive
 * a reload and bookmark, and would send every later Back to a stale editor.
 * Read once and erased.
 */

const KEY = "bd-viewer-return";

export function markViewerReturn(meetingId: string, href: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ meetingId, href }));
  } catch {
    // Non-fatal: the viewer still opens; Back falls back to dashboard/archive.
  }
}

/** Return href at most once for this meeting, then cleared. */
export function takeViewerReturn(meetingId: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const parsed = JSON.parse(raw) as { meetingId?: unknown; href?: unknown };
    if (parsed.meetingId !== meetingId) return null;
    return typeof parsed.href === "string" && parsed.href.length > 0
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}
