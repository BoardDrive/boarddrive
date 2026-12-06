import "server-only";

import { and, eq, gte, max, ne, notInArray, or, sql } from "drizzle-orm";

import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import { loginHistory, users } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  parseHiddenActiveUserEmails,
  RECENT_ACTIVITY_LOOKBACK_MS,
  selectRecentActiveUsers,
  type RecentActiveUser,
} from "@/lib/recent-activity";

/**
 * Authenticated tenant users who have been in the app yesterday or today.
 *
 * Superuser-only on the dashboard. The platform-admin shadow row is an FK
 * anchor, not a real district account, so it never appears, and neither does
 * any address listed in `HIDDEN_ACTIVE_USER_EMAILS`. Both exclusions are in the
 * WHERE clause rather than applied after the read: the strip never renders an
 * email, so a row filtered later would still have crossed the wire.
 */
export async function getRecentActiveUsers(): Promise<RecentActiveUser[]> {
  const db = await getTenantDb();
  const cutoff = new Date(Date.now() - RECENT_ACTIVITY_LOOKBACK_MS);

  const lastLogin = db
    .select({
      userId: loginHistory.userId,
      lastLoginAt: max(loginHistory.loginAt).as("last_login_at"),
    })
    .from(loginHistory)
    .groupBy(loginHistory.userId)
    .as("last_login");

  const hiddenEmails = parseHiddenActiveUserEmails(
    process.env.HIDDEN_ACTIVE_USER_EMAILS
  );
  const notHidden =
    hiddenEmails.length === 0
      ? undefined
      : and(
          notInArray(sql`lower(${users.email})`, hiddenEmails),
          or(
            sql`${users.secondaryEmail} is null`,
            notInArray(sql`lower(${users.secondaryEmail})`, hiddenEmails)
          )
        );

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      image: users.image,
      lastSeenAt: users.lastSeenAt,
      lastLoginAt: lastLogin.lastLoginAt,
    })
    .from(users)
    .leftJoin(lastLogin, eq(lastLogin.userId, users.id))
    .where(
      and(
        ne(users.id, PLATFORM_ADMIN_USER_ID),
        or(gte(users.lastSeenAt, cutoff), gte(lastLogin.lastLoginAt, cutoff)),
        notHidden
      )
    );

  return selectRecentActiveUsers(rows);
}
