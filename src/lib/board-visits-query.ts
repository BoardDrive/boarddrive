import "server-only";

import { eq, inArray, max } from "drizzle-orm";

import type { TenantDatabase } from "@/lib/db/tenant-db";
import { loginHistory, meetings, users } from "@/lib/db/schema";
import {
  summarizeBoardVisits,
  type BoardRole,
  type BoardVisitSummary,
} from "@/lib/board-visits";

const BOARD_ROLES: BoardRole[] = ["BOARD_PRESIDENT", "BOARD_MEMBER"];

/**
 * Every board member's last visit, against this meeting's publish time.
 *
 * Two sources, because either alone is wrong: `login_history` misses anyone
 * whose session never expired, and `users.lastSeenAt` is throttled and holds
 * only the most recent value. The later of the two is the honest answer to
 * "have they been in since the agenda went out".
 *
 * Returns null when the meeting does not exist, so the route can 404 rather
 * than report an empty board.
 */
export async function loadBoardVisits(
  db: TenantDatabase,
  meetingId: string
): Promise<BoardVisitSummary | null> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, publishedAt: true },
  });
  if (!meeting) return null;

  // Same shape as /api/admin/users' last-login subquery: one row per user,
  // folded in the database rather than pulling the whole login history back.
  const lastLogin = db
    .select({
      userId: loginHistory.userId,
      lastLoginAt: max(loginHistory.loginAt).as("last_login_at"),
    })
    .from(loginHistory)
    .groupBy(loginHistory.userId)
    .as("last_login");

  const rows = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      image: users.image,
      lastSeenAt: users.lastSeenAt,
      lastLoginAt: lastLogin.lastLoginAt,
    })
    .from(users)
    .leftJoin(lastLogin, eq(lastLogin.userId, users.id))
    .where(inArray(users.role, BOARD_ROLES));

  return summarizeBoardVisits(
    rows.map((r) => ({ ...r, role: r.role as BoardRole })),
    meeting.publishedAt
  );
}
