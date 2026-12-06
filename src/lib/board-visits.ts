/**
 * Which board members have been into the app since an agenda was published.
 *
 * This measures SIGN-INS AND APP ACTIVITY, not opens of this particular
 * agenda: nothing in the schema records who read what. A board member who was
 * in the app after the agenda went out is counted; one who read the emailed
 * PDF or a printed packet without signing in is not. The UI has to say so —
 * "did not sign in" is a very different claim from "did not read it", and this
 * number will be read as the second unless the label prevents it.
 *
 * Two timestamps feed it, and the later one wins. `login_history` alone would
 * undercount badly: a member who stays signed in on an iPad generates no new
 * login rows, so an accurate reading of "came back after publication" needs
 * `users.lastSeenAt` too.
 *
 * Plain module, no server-only deps: the Tools menu is a client component.
 */

/** The two roles that sit on the board. */
export type BoardRole = "BOARD_PRESIDENT" | "BOARD_MEMBER";

/** One board member's standing, as the roster renders it. */
export interface BoardVisit {
  userId: string;
  name: string | null;
  email: string;
  role: BoardRole;
  /** Profile photo URL from their Google account, when they have one. */
  image: string | null;
  /** Latest sign-in or app activity, whichever is later. ISO, or null. */
  lastVisitAt: string | null;
  /** Whether that visit falls on or after the agenda was published. */
  sincePublished: boolean;
}

export interface BoardVisitSummary {
  /** Null when the meeting has never been published. */
  publishedAt: string | null;
  /** Board members who have been in since publication. */
  visited: number;
  /** Board members on the roster at all. */
  total: number;
  /** Visited first, then longest-absent, then by name. */
  members: BoardVisit[];
}

/** One member's raw timestamps, straight off the join. */
export interface BoardVisitRow {
  userId: string;
  name: string | null;
  email: string;
  role: BoardRole;
  image?: string | null;
  lastLoginAt: Date | string | null;
  lastSeenAt: Date | string | null;
}

/** Milliseconds for a timestamp that may arrive as a Date or an ISO string. */
function ms(value: Date | string | null): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Fold the join into what the menu renders. Pure — the caller supplies both
 * the rows and the publish time, so this is decided the same way every time
 * and can be tested without a database.
 */
export function summarizeBoardVisits(
  rows: BoardVisitRow[],
  publishedAt: Date | string | null
): BoardVisitSummary {
  const cutoff = ms(publishedAt);

  const members: BoardVisit[] = rows.map((row) => {
    const login = ms(row.lastLoginAt);
    const seen = ms(row.lastSeenAt);
    const latest =
      login == null && seen == null ? null : Math.max(login ?? 0, seen ?? 0);
    return {
      userId: row.userId,
      name: row.name,
      email: row.email,
      role: row.role,
      image: row.image ?? null,
      lastVisitAt: latest == null ? null : new Date(latest).toISOString(),
      // An unpublished meeting has no cutoff to clear, so nobody counts —
      // "5 of 7 since published" is meaningless before publication.
      sincePublished: cutoff != null && latest != null && latest >= cutoff,
    };
  });

  // Who has been in comes first, most recent at the top; then everyone who
  // hasn't, oldest visit last, so the people to chase collect at the bottom.
  members.sort((a, b) => {
    if (a.sincePublished !== b.sincePublished) return a.sincePublished ? -1 : 1;
    const at = ms(a.lastVisitAt) ?? -Infinity;
    const bt = ms(b.lastVisitAt) ?? -Infinity;
    if (at !== bt) return bt - at;
    return (a.name ?? a.email).localeCompare(b.name ?? b.email);
  });

  return {
    publishedAt: publishedAt
      ? (publishedAt instanceof Date ? publishedAt : new Date(publishedAt)).toISOString()
      : null,
    visited: members.filter((m) => m.sincePublished).length,
    total: members.length,
    members,
  };
}
