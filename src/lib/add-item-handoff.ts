"use client";

/**
 * One-shot note from the agenda quick view to the meeting editor: open the
 * add-item wizard for this section.
 *
 * The + used to create an Untitled item and jump into the item editor. It now
 * opens the same wizard the agenda page uses. When the click happens on an
 * item editor, the meeting builder is not mounted yet — so the section id is
 * stashed here, the navigation to `/edit` runs, and the builder reads it once
 * on mount. When the click happens on `/edit` itself, the builder handles it
 * in place via `QuickNavProvider` and this stash is unused.
 *
 * `sessionStorage`, not a query parameter: a `?addItem=` in the URL would
 * survive a reload and reopen the wizard on every refresh of a bookmarked
 * agenda. Read once and erased.
 */

const KEY = "bd-add-item-section";

export function markAddItemSection(meetingId: string, sectionId: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ meetingId, sectionId }));
  } catch {
    // Non-fatal: the agenda page still opens, just without the wizard.
  }
}

/** Section id at most once for this meeting, then cleared. */
export function takeAddItemSection(meetingId: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const parsed = JSON.parse(raw) as { meetingId?: unknown; sectionId?: unknown };
    if (parsed.meetingId !== meetingId) return null;
    return typeof parsed.sectionId === "string" ? parsed.sectionId : null;
  } catch {
    return null;
  }
}

/**
 * The same one-shot note for a section title clicked in the quick view while
 * on an item editor: go to the agenda with that section open and centered.
 * Same `sessionStorage` reasoning as above — a reload must not re-scroll.
 */
const FOCUS_KEY = "bd-focus-section";

export function markFocusSection(meetingId: string, sectionId: string): void {
  try {
    sessionStorage.setItem(FOCUS_KEY, JSON.stringify({ meetingId, sectionId }));
  } catch {
    // Non-fatal: the agenda page still opens, just not scrolled.
  }
}

/** Section id at most once for this meeting, then cleared. */
export function takeFocusSection(meetingId: string): string | null {
  try {
    const raw = sessionStorage.getItem(FOCUS_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(FOCUS_KEY);
    const parsed = JSON.parse(raw) as { meetingId?: unknown; sectionId?: unknown };
    if (parsed.meetingId !== meetingId) return null;
    return typeof parsed.sectionId === "string" ? parsed.sectionId : null;
  } catch {
    return null;
  }
}
