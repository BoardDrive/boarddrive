/**
 * Which drawing of the minutes editor a superuser is working in.
 *
 * There are two on `/meetings/[id]/minutes-review`: the list editor (a tile per
 * agenda entry, stacked — "forms" internally, which is what saved choices and
 * `?view=` links already say) and the cards editor (the same entries one at a
 * time, each with its own AI text). They read and write the same rows through
 * the same hook — the choice is a layout preference, not a permission.
 *
 * The toggle remembers which way it was last set:
 *
 *   `?view=` on the URL → an explicit link, for this visit only
 *   localStorage        → what this person last chose, on any meeting
 *   neither             → the list editor
 *
 * List is the default on purpose: it is what everyone has had, so nobody
 * arrives at a screen they did not ask for. A browser that still holds the
 * retired "paper" choice reads it as junk and lands on List.
 *
 * Every read and write is wrapped, because localStorage throws in a private
 * window and can be blocked outright. Losing it means the toggle stops
 * remembering, not that the editor stops working.
 */

export type MinutesEditorView = "forms" | "cards";

export const MINUTES_EDITOR_VIEW_KEY = "bd-minutes-editor";

export function isMinutesEditorView(value: unknown): value is MinutesEditorView {
  return value === "forms" || value === "cards";
}

/** The remembered choice, or null if there isn't one (or storage is closed). */
export function readStoredMinutesEditorView(): MinutesEditorView | null {
  try {
    const stored = window.localStorage.getItem(MINUTES_EDITOR_VIEW_KEY);
    return isMinutesEditorView(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Remember a choice. Silent on failure — see the note above. */
export function storeMinutesEditorView(view: MinutesEditorView): void {
  try {
    window.localStorage.setItem(MINUTES_EDITOR_VIEW_KEY, view);
  } catch {
    /* private window, or site data blocked */
  }
}

/**
 * Which editor to draw. Nothing here is a security boundary — every editor
 * calls the same routes behind the same role gate — it only decides which
 * layout renders.
 */
export function resolveMinutesEditorView({
  override,
  stored,
}: {
  /** `?view=` — an explicit link beats the remembered choice. */
  override?: string | null;
  stored?: string | null;
}): MinutesEditorView {
  if (isMinutesEditorView(override)) return override;
  if (isMinutesEditorView(stored)) return stored;
  return "forms";
}
