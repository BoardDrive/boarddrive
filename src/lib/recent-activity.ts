/**
 * Who has been in the app since yesterday — not who opened a particular
 * agenda. `login_history` alone undercounts people who stay signed in;
 * `users.lastSeenAt` is the ongoing-activity timestamp. The later of the two
 * is what "active" means here, same as board-visit tracking.
 *
 * The window is calendar yesterday + today in America/Chicago, matching how
 * the dashboard already decides which meeting is "today". A rolling 48 hours
 * is used only as a SQL prefilter so timezone edges are not dropped.
 */

export const ACTIVITY_TIME_ZONE = "America/Chicago";

/** Wide enough to cover "yesterday" in any US offset plus Chicago DST. */
export const RECENT_ACTIVITY_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/**
 * Addresses that never appear in the strip, from `HIDDEN_ACTIVE_USER_EMAILS`
 * (comma-separated). An operator's own account is a real district member — it
 * signs in, it edits agendas — so it cannot be excluded by role or by the
 * platform-admin shadow row. This is the deployment saying "don't show me to
 * myself"; it hides the face, it does not change what the account can do.
 *
 * Pure and takes the raw value: this module is imported by the client strip, so
 * the env read stays in the server-only query.
 */
export function parseHiddenActiveUserEmails(
  raw: string | undefined
): string[] {
  return (raw ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

/** Faces in the dashboard strip before the leftover count collapses into +N. */
export const ACTIVE_AVATAR_LIMIT = 5;

export interface RecentActivityRow {
  id: string;
  name: string;
  image: string | null;
  lastLoginAt: Date | string | null;
  lastSeenAt: Date | string | null;
}

/** What the dashboard strip actually renders. */
export interface RecentActiveUser {
  id: string;
  name: string;
  image: string | null;
}

function timestampMs(value: Date | string | null): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

export function latestActivityMs(
  row: Pick<RecentActivityRow, "lastLoginAt" | "lastSeenAt">
): number | null {
  const login = timestampMs(row.lastLoginAt);
  const seen = timestampMs(row.lastSeenAt);
  if (login == null && seen == null) return null;
  return Math.max(login ?? 0, seen ?? 0);
}

/** First and last initials. A single-word name yields just the first letter. */
export function nameInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = [...parts[0]][0];
  if (!first) return "?";
  if (parts.length === 1) return first.toUpperCase();
  const last = [...parts[parts.length - 1]][0];
  if (!last) return first.toUpperCase();
  return (first + last).toUpperCase();
}

export function calendarDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function previousCalendarDay(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number);
  if (!year || !month || !day) return ymd;
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

export function isYesterdayOrToday(
  at: Date,
  now: Date,
  timeZone: string = ACTIVITY_TIME_ZONE
): boolean {
  const day = calendarDay(at, timeZone);
  const today = calendarDay(now, timeZone);
  return day === today || day === previousCalendarDay(today);
}

/**
 * Keep people whose latest sign-in or last-seen falls on yesterday or today,
 * most recently active first.
 */
export function selectRecentActiveUsers(
  rows: RecentActivityRow[],
  now: Date = new Date(),
  timeZone: string = ACTIVITY_TIME_ZONE
): RecentActiveUser[] {
  return rows
    .map((row) => ({ row, at: latestActivityMs(row) }))
    .filter((entry): entry is { row: RecentActivityRow; at: number } => {
      if (entry.at == null) return false;
      return isYesterdayOrToday(new Date(entry.at), now, timeZone);
    })
    .sort(
      (a, b) => b.at - a.at || a.row.name.localeCompare(b.row.name)
    )
    .map(({ row }) => ({
      id: row.id,
      name: row.name,
      image: row.image,
    }));
}

export function splitActiveAvatars<T>(users: T[]): {
  visible: T[];
  overflow: T[];
} {
  if (users.length <= ACTIVE_AVATAR_LIMIT) {
    return { visible: users, overflow: [] };
  }
  return {
    visible: users.slice(0, ACTIVE_AVATAR_LIMIT),
    overflow: users.slice(ACTIVE_AVATAR_LIMIT),
  };
}
