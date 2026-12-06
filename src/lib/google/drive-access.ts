/**
 * Deferred Google Drive consent — the client-safe half.
 *
 * Ordinary Google sign-in asks only for `openid email profile`. The per-file
 * Drive scope is requested the first time someone does something that reads
 * or writes their OWN Drive (the Picker, exporting minutes to a Google Doc),
 * not at sign-in: a new district's first login used to hit a second Google
 * consent screen for a permission most of them never use — uploads go to
 * hosted storage and need no Google token at all.
 *
 * Server routes answer DRIVE_ACCESS_REQUIRED when the person's stored grant
 * lacks `drive.file`; the client sends them through `connectDriveUrl()`, which
 * is GET /api/google/connect-drive — an ordinary Google sign-in for the same
 * user with the extra scope, landing back on the page they were on.
 */

/** The per-file Drive scope — the only Drive access this app asks a person for. */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Error `code` a route returns when the caller has no Drive grant yet. */
export const DRIVE_ACCESS_REQUIRED = "google-drive-access-required";

/** Where to send the browser to grant Drive access, returning to `returnTo`. */
export function connectDriveUrl(prefix: string, returnTo: string): string {
  return `${prefix}/api/google/connect-drive?returnTo=${encodeURIComponent(returnTo)}`;
}

/** Navigate away to grant Drive access, coming back to the current page. */
export function startDriveConnect(prefix: string): void {
  const here = `${window.location.pathname}${window.location.search}`;
  window.location.assign(connectDriveUrl(prefix, here));
}
