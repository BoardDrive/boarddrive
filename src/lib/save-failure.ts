/**
 * The message to show when an editor save fails.
 *
 * The API client throws with the server's own `error` string, which is written
 * for the person reading it (the publish freeze explains what to unpublish).
 * Show that whenever there is one, else a generic connection message.
 */
export function saveFailureMessage(err: unknown): string {
  const message = err instanceof Error ? err.message.trim() : "";
  return message || "Couldn't save your changes. Check your connection and try again.";
}
