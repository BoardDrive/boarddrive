/**
 * Where a district finishes its draft minutes — a tenant setting, chosen on
 * Settings › Minutes Tools. Client-safe: the settings page and both editors
 * read the type.
 *
 *   "app"     Finalize: the draft is assembled into one document that is
 *             edited here (`finalized.ts`). Needs no Google account or Drive.
 *             The default.
 *   "google"  Open in Google Docs: the draft is exported to a Google Doc and
 *             editing moves there (`google-doc-export.ts`).
 *
 * One or the other, never both: each route refuses while the other's record
 * exists, so a meeting cannot end up with two documents claiming to be its
 * minutes.
 */
export const MINUTES_FINISH_IN_SETTING_KEY = "minutesFinishIn";

export type MinutesFinishIn = "google" | "app";

export function isMinutesFinishIn(value: unknown): value is MinutesFinishIn {
  return value === "google" || value === "app";
}
