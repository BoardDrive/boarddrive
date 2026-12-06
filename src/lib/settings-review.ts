/**
 * The "Review your district's settings" banner on a new district's dashboard.
 *
 * A new district runs on defaults nobody there chose — closed agendas, the
 * seeded ★ template, AI reading every upload. The banner puts the six that
 * matter in front of its superusers, each a deep link into the settings modal,
 * until one of three things ends it:
 *
 * - a superuser clicks "I've reviewed these" — stored as the tenant setting
 *   `settingsReviewedAt`, so it ends for every superuser on every device;
 * - `SETTINGS_REVIEW_WINDOW_DAYS` pass since the district's first sign-in
 *   (not its creation: a district is often provisioned days before anyone
 *   there logs in, and a creation-based clock would expire unseen);
 * - "Hide for today", which is per browser — a cookie that expires on its own
 *   at the viewer's next local midnight (`snoozeExpiry`), read on the server so
 *   a snoozed banner never paints and then vanishes.
 *
 * Collapse is separate from those: a chevron folds the body away, and a second
 * per-browser cookie remembers that choice until the review window ends. The
 * header stays so the banner is still there until they finish or snooze.
 *
 * Client-safe: no server imports. The loader is `settings-review-server.ts`.
 */

export const SETTINGS_REVIEWED_AT_KEY = "settingsReviewedAt";
export const SETTINGS_REVIEW_WINDOW_DAYS = 30;
export const SETTINGS_REVIEW_SNOOZE_COOKIE = "bd-settings-review-snooze";
export const SETTINGS_REVIEW_COLLAPSED_COOKIE = "bd-settings-review-collapsed";

/** Window event that opens the banner without touching the collapse cookie.
 *  The dashboard tour fires it on its last step and whenever the tour ends. */
export const SETTINGS_REVIEW_EXPAND_EVENT = "settings-review-expand";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the banner says about each setting's current value. */
export interface SettingsReviewSummary {
  meetingDefaults: string;
  users: string;
  publicVisibility: string;
  defaultTemplate: string;
}

/**
 * Whether the review is still owed. `firstSignInAt` null means nobody has a
 * recorded sign-in yet (the viewer is the first, or signed in by a path that
 * records none) — the window has not started, so it is due.
 */
export function isSettingsReviewDue(input: {
  reviewedAt: string | null;
  firstSignInAt: Date | null;
  now: Date;
}): boolean {
  if (input.reviewedAt && input.reviewedAt.trim() !== "") return false;
  if (!input.firstSignInAt) return true;
  const elapsed = input.now.getTime() - input.firstSignInAt.getTime();
  return elapsed < SETTINGS_REVIEW_WINDOW_DAYS * DAY_MS;
}

/** Both review cookies name the tenant they were set in, so one browser
 * signed in to two districts tracks each separately. */
export function cookieListsTenant(
  cookieValue: string | undefined,
  tenantId: string
): boolean {
  return !!cookieValue && cookieValue.split(",").includes(tenantId);
}

export function isSettingsReviewSnoozed(
  cookieValue: string | undefined,
  tenantId: string
): boolean {
  return cookieListsTenant(cookieValue, tenantId);
}

export function isSettingsReviewCollapsed(
  cookieValue: string | undefined,
  tenantId: string
): boolean {
  return cookieListsTenant(cookieValue, tenantId);
}

/**
 * When "Hide for today" runs out: the next midnight in the browser's own time
 * zone. Computed client-side on purpose — the server has no idea where the
 * viewer is, and the browser drops the cookie at `expires` by itself.
 */
export function snoozeExpiry(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}

/** Collapse cookie lasts as long as the review window — after that the banner
 * is gone anyway, so a longer cookie would only leak a preference for a
 * district that no longer shows one. */
export function collapsedCookieMaxAgeDays(): number {
  return SETTINGS_REVIEW_WINDOW_DAYS;
}

/** Cookie value after adding `tenantId`, keeping any other district's. */
export function cookieWithTenant(current: string | undefined, tenantId: string): string {
  const ids = (current ?? "").split(",").filter((id) => id && id !== tenantId);
  return [...ids, tenantId].join(",");
}

/** Cookie value after removing `tenantId`, keeping any other district's. */
export function cookieWithoutTenant(current: string | undefined, tenantId: string): string {
  return (current ?? "").split(",").filter((id) => id && id !== tenantId).join(",");
}

/** Cookie value after snoozing `tenantId`, keeping any other district's. */
export function snoozeCookieValue(current: string | undefined, tenantId: string): string {
  return cookieWithTenant(current, tenantId);
}

export function describeMeetingDefaults(time: string | null, location: string | null): string {
  const t = time?.trim() || "";
  const l = location?.trim() || "";
  if (t && l) return `${t} · ${l}`;
  if (t) return `${t} · no default location`;
  if (l) return `No default time · ${l}`;
  return "No default time or location";
}

export function describeUsers(superusers: number, boardMembers: number): string {
  const su = `${superusers} superuser${superusers === 1 ? "" : "s"}`;
  const board =
    boardMembers === 0
      ? "no board members yet"
      : `${boardMembers} board member${boardMembers === 1 ? "" : "s"}`;
  return `${su} · ${board}`;
}

export function describePublicVisibility(mode: "hidden" | "pdf" | "full"): string {
  if (mode === "full") return "Anyone can view published agendas";
  if (mode === "pdf") return "The public sees a list of meetings with agenda PDFs";
  return "Published agendas are hidden from the public";
}

export function describeDefaultTemplate(name: string | null): string {
  return name ? `★ ${name}` : "No default template";
}
