"use client";

/**
 * A one-shot note from whatever created an item to the editor that opens it.
 *
 * Used when an item is created with a placeholder title and the editor should
 * open with that title selected so typing replaces it. `sessionStorage`, not
 * a query parameter: a `?new=1` in the URL survives a reload, a bookmark and
 * a pasted link, and would re-select the title of an item that has had a real
 * name for a week. This is read once and erased, so it can only ever fire for
 * the navigation it was written for.
 *
 * Both calls are safe where storage is unavailable (private mode, storage
 * disabled) — the editor simply opens without the title selected.
 */

const KEY = "bd-new-item-id";

export function markItemAsNew(itemId: string): void {
  try {
    sessionStorage.setItem(KEY, itemId);
  } catch {
    // Non-fatal: the editor just opens without the title selected.
  }
}

/** True at most once per created item, and only for that item. */
export function takeItemIsNew(itemId: string): boolean {
  try {
    if (sessionStorage.getItem(KEY) !== itemId) return false;
    sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
