// Centralized constants used across the codebase.

/** How long settings are cached before re-fetching from the database (ms). */
export const SETTINGS_CACHE_TTL_MS = 60_000;

/**
 * How long a user's role/tenant data cached in the JWT is trusted before the
 * `jwt` callback re-fetches it from the database (ms). The callback runs on
 * every session read (every middleware pass, every `/api/auth/session` poll,
 * every server-component render), so re-querying Neon on each invocation
 * hammered the auth path and tripped Neon's 429 rate limit. Throttling to this
 * window collapses the per-request query volume.
 *
 * Trade-off: an admin-initiated in-tenant role downgrade (e.g. SUPERUSER→STAFF)
 * and `mustChangePassword` lag by up to this window in the TOKEN.
 *
 * What that staleness does and does not reach — this used to claim `proxy.ts`
 * ran its own 30s membership cache, which it does not, so read the real
 * boundary carefully before relying on this value:
 *
 *   - `proxy.ts` gates navigation on the JWT's `tenantId`/`role` alone, with no
 *     database query. Those redirects are therefore stale for up to this window:
 *     a demoted or deleted user may still be routed to an /admin page shell.
 *   - Every read or write of tenant DATA re-verifies authoritatively per
 *     request. `resolveAuth()` in src/lib/api-auth.ts re-reads the user's row in
 *     the tenant database on each call, returning `no-membership` for a deleted
 *     user and the live role for a demoted one, and every API route and
 *     role-sensitive page resolves through it (see the `getAuthUser()` note in
 *     the minutes-review page).
 *
 * Data access used to be revoked immediately on the strength of that second
 * bullet. It is not any more: `resolveAuth()` now serves that authoritative
 * read from a per-instance cache for MEMBERSHIP_CACHE_TTL_MS (below), so both
 * the shell AND the data lag a removal or a demotion. Read that constant
 * before relying on either window.
 *
 * Lowering this value narrows the shell window at the cost of more auth-path
 * queries — the 429s described above are what pushed it to an hour.
 */
export const ROLE_REFRESH_TTL_MS = 60 * 60_000;

/**
 * How long `resolveAuth()` (src/lib/api-auth.ts) trusts a membership it has
 * already resolved, before reading the user's row from the tenant database
 * again (ms).
 *
 * Why it exists: that read is the last database round trip on the auth path,
 * and with `poolQueryViaFetch` it is a full HTTP round trip to Neon in front
 * of every protected request — including every autosave PUT, of which an
 * editing session makes dozens.
 *
 * What it costs: a user deleted or demoted keeps the access their last
 * resolution granted for up to this window, on any instance holding it. That
 * is a deliberate choice, not an oversight — chosen against a stated tolerance
 * of 30–60 minutes for delayed deactivation. If that tolerance ever changes,
 * this number is the one to change; nothing else needs to move.
 *
 * What it does NOT reach: tenant suspension (checked against the registry on
 * every call, on its own 60s window), and refusals (never cached, so adding a
 * user takes effect at once). See src/lib/membership-cache.ts.
 */
export const MEMBERSHIP_CACHE_TTL_MS = 30 * 60_000;

/** Default character limit when extracting text from files for AI labeling. */
export const DEFAULT_TEXT_EXTRACT_CHARS = 3_000;

/** Default max PDF pages to extract for AI labeling. */
export const DEFAULT_TEXT_EXTRACT_PAGES = 2;

/** Max PDF pages sent to AI for full attachment summarization. */
export const DEFAULT_PDF_SUMMARY_PAGES = 10;

/** Char limit for the upfront extraction performed at upload time. The
 *  description prompt slices its smaller window from this; the workflow
 *  summary prompt uses the full result. Sized to comfortably cover ~10 pages
 *  of typical prose so the summary path keeps its current breadth. */
export const DEFAULT_FULL_EXTRACT_CHARS = 30_000;

/** Duration for UI toast/status messages before auto-dismiss (ms). */
export const UI_TOAST_TIMEOUT_MS = 3_000;

/**
 * Database connection pool configuration.
 *
 * `idleTimeoutMillis` is deliberately short. An idle connection to Neon is a
 * liability rather than a saving here: Vercel freezes the function instance
 * between requests and Neon suspends the compute after five minutes idle, so a
 * socket held open across either one is usually dead when the next request
 * reaches for it — which is what produced `read ECONNRESET` in production.
 * Closing early costs a reconnect; holding on costs a failed request.
 */
export const DB_POOL_CONFIG = {
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 10_000,
  max: 10,
};

/**
 * Hard cap on a single uploaded/copied file (bytes). Enforced server-side
 * before reading the body into memory so a single multi-GB upload can't OOM
 * the function instance. 100 MB covers realistic board packets (large
 * scanned PDFs included); raise if real uploads start hitting it.
 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/**
 * Hard cap on a Minute Maker recording uploaded to hosted storage. Separate
 * from MAX_UPLOAD_BYTES because a two-hour meeting recording routinely runs
 * 100–200 MB, and a video export far more. Matches Deepgram's 2 GB ceiling
 * (MAX_AUDIO_BYTES in src/ee/transcripts/audio.ts): the transcription step
 * streams the object straight through, so the function's memory is not the
 * limit — the provider is.
 */
export const MAX_AUDIO_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * Largest file the browser also sends to /api/drive/ingest alongside its
 * direct upload to Drive, so the server can skip downloading it back. The
 * saving is the ~0.45s Drive download minus the time to send the bytes from
 * the browser, which only stays positive for small files on a school network.
 * Well under Vercel's ~4.5 MB request-body cap either way.
 */
export const INLINE_INGEST_MAX_BYTES = 1024 * 1024;

/**
 * Default ceiling on AI generation requests per tenant per UTC day.
 *
 * A spend guard, not a usage target: far above what a district doing ordinary
 * agenda work will reach, and low enough that a runaway script or a stolen
 * session cannot run up an unbounded provider bill. Override per district with
 * the `aiDailyRequestLimit` setting (0 disables the cap), or deployment-wide
 * with AI_DAILY_REQUEST_LIMIT.
 */
export const AI_DAILY_REQUEST_LIMIT_DEFAULT = 500;

/**
 * The ceiling for a FREE district, whatever the setting says.
 *
 * Free runs the Pro trial tools on one meeting (Minute Maker, the Quality
 * Reviews) plus file descriptions on every upload, for a district paying
 * nothing, so it gets a lower ceiling than the paid default. Applied as a
 * minimum over the resolved limit: an override cannot raise it, and the
 * "0 disables the cap" escape hatch does not reach FREE.
 */
export const AI_DAILY_REQUEST_LIMIT_FREE = 100;

/**
 * Stamped on every AI Gateway request, and used to filter the usage report
 * back down to this app.
 *
 * The gateway's reporting endpoint is scoped to the whole Vercel TEAM, not to
 * a key or a project. Anything else on that team — another app, a script, a
 * colleague experimenting — lands in the same report, so an unfiltered read
 * bills districts for traffic that was never theirs. Filtering on this tag
 * (`tags=` is applied before aggregation) is what makes the numbers this app's
 * own.
 *
 * Both halves must agree on the literal: src/ee/ai/reporting-tags.ts writes it,
 * src/lib/vercel/ai-gateway-report.ts filters on it. Changing it orphans every
 * request already tagged with the old value, so it is effectively permanent —
 * historical spend would drop out of the report the moment it changed.
 */
export const AI_APP_TAG = "app:boarddrive";

/**
 * Dictated-note summarization (Private note mic button). Shared so the modal's
 * custom-length input and the route's validation cannot drift into a UI that
 * offers a length the server rejects.
 */
export const DICTATION_WORD_PRESETS = [50, 100, 150] as const;
export const DICTATION_MIN_WORDS = 20;
export const DICTATION_MAX_WORDS = 500;
/** Roughly an hour of continuous speech. Past this it is a runaway session. */
export const DICTATION_MAX_TRANSCRIPT_CHARS = 60_000;

/**
 * Longest utterance the "Do It For Me" command panel accepts. Shared so the
 * box, the microphone that dictates into it, and the route that reads it
 * cannot drift: `maxLength` caps typing but does nothing about a value set
 * programmatically, so dictation has to apply the same ceiling itself or it
 * would quietly compose a request the server then refuses.
 */
export const COMMAND_UTTERANCE_MAX_CHARS = 400;

/**
 * Mux PLAYBACK ID for the "how BoardDrive syncs with Google Drive" explainer
 * shown in `DriveConnectModal` once a district picks their folder.
 *
 * A fixed onboarding asset, not a per-tenant or admin-editable setting — same
 * shape as `RECORDS_FOLDER_NAME` or `DEFAULT_TENANT_SLUG`, a constant this
 * codebase owns rather than a value a superuser configures. The Mux asset is
 * public playback policy: no signed URL, no server-side token, the id alone
 * is enough for `<mux-player playback-id>` to stream it.
 *
 * Mux gives every asset TWO different ids on the same dashboard page — the
 * Asset ID at the top, and one or more Playback IDs further down under
 * "Playback IDs" — and only the latter resolves through stream.mux.com.
 * This constant held the Asset ID for a while (`wwBTag00Vg...`), which is why
 * the explainer looked like it "played for a moment then went to the
 * checklist" even after the CSP was fixed to let stream.mux.com through:
 * Mux legitimately 404s a playback request for an id that was never a
 * Playback ID, `<mux-player>` fires `error`, and `DriveConnectVideo`'s
 * fail-open `onError` treats that the same as the video actually finishing.
 */
export const DRIVE_CONNECT_VIDEO_PLAYBACK_ID = "WaEkx1PptTMhcELpcxqa02agOe3L3y2oOLKLjD7k6jpI";
