import { effectiveArchiveMode, PUBLIC_ARCHIVE_MODE_KEY, storedArchiveMode } from "@/lib/public-archive";
import { and, eq, inArray, min, ne, sql } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { loginHistory, templates, users } from "@/lib/db/schema";
import { getTenantSettings } from "@/lib/settings";
import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import type { Plan } from "@/lib/types";
import {
  SETTINGS_REVIEWED_AT_KEY,
  describeDefaultTemplate,
  describeMeetingDefaults,
  describePublicVisibility,
  describeUsers,
  isSettingsReviewDue,
  type SettingsReviewSummary,
} from "@/lib/settings-review";

/**
 * The settings-review banner's data, or null when the review is no longer
 * owed. Callers check the role and the snooze cookie first — this costs a few
 * queries and only a superuser who has not snoozed should pay them.
 *
 * `brandLogo` is deliberately not read here: it can hold an inline data URI,
 * and the client already has it from `useRole()`.
 */
export async function loadSettingsReview(
  db: TenantDatabase,
  tenantId: string,
  plan: Plan
): Promise<SettingsReviewSummary | null> {
  const [values, [firstSignIn]] = await Promise.all([
    getTenantSettings(
      [
        SETTINGS_REVIEWED_AT_KEY,
        "defaultMeetingTime",
        "defaultLocation",
        PUBLIC_ARCHIVE_MODE_KEY,
        "hideFromPublic",
      ],
      tenantId
    ),
    db
      .select({ at: min(loginHistory.loginAt) })
      .from(loginHistory)
      .where(ne(loginHistory.userId, PLATFORM_ADMIN_USER_ID)),
  ]);

  const due = isSettingsReviewDue({
    reviewedAt: values[SETTINGS_REVIEWED_AT_KEY],
    firstSignInAt: firstSignIn?.at ?? null,
    now: new Date(),
  });
  if (!due) return null;

  const [roleCounts, defaultTemplate] = await Promise.all([
    db
      .select({ role: users.role, n: sql<number>`count(*)::int` })
      .from(users)
      .where(
        and(
          ne(users.id, PLATFORM_ADMIN_USER_ID),
          inArray(users.role, ["SUPERUSER", "BOARD_PRESIDENT", "BOARD_MEMBER"])
        )
      )
      .groupBy(users.role),
    db.query.templates.findFirst({
      where: eq(templates.isDefault, true),
      columns: { name: true },
    }),
  ]);

  const count = (role: string) => roleCounts.find((r) => r.role === role)?.n ?? 0;

  // Same rule as getPublicArchiveMode(): the stored choice (or the old switch
  // when never saved), capped by the plan.
  const archiveMode = effectiveArchiveMode(
    storedArchiveMode(values[PUBLIC_ARCHIVE_MODE_KEY], values.hideFromPublic, plan),
    plan,
  );

  return {
    meetingDefaults: describeMeetingDefaults(values.defaultMeetingTime, values.defaultLocation),
    users: describeUsers(count("SUPERUSER"), count("BOARD_PRESIDENT") + count("BOARD_MEMBER")),
    publicVisibility: describePublicVisibility(archiveMode),
    defaultTemplate: describeDefaultTemplate(defaultTemplate?.name ?? null),
  };
}
