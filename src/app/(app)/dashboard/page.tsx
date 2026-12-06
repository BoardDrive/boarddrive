import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import type { Role } from "@/lib/types";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantSlug, getTenantContext } from "@/lib/tenant";
import { getToolsVisibilityWithStates } from "@/lib/tools-config";
import {
  getDashboardMeetings,
  getArchivedMeetings,
  type ArchiveSearchResult,
} from "@/lib/db/queries";
import { getRecentActiveUsers } from "@/lib/recent-activity-query";
import { HOME_DISTRICT_COOKIE } from "@/lib/auth-tenant";
import { districtDoorFor, platformSessionLanding } from "@/lib/platform-landing";
import { getTenantDb } from "@/lib/db/tenant-db";
import { tourCompletions } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getReviewPreviewAudience } from "@/lib/db/queries";
import { phoneBriefingStatuses } from "@/lib/permissions";
import { loadCallPhone } from "@/lib/call-phone";
import type { RecentActiveUser } from "@/lib/recent-activity";
import { loadSettingsReview } from "@/lib/settings-review-server";
import {
  SETTINGS_REVIEW_COLLAPSED_COOKIE,
  SETTINGS_REVIEW_SNOOZE_COOKIE,
  isSettingsReviewCollapsed,
  isSettingsReviewSnoozed,
  type SettingsReviewSummary,
} from "@/lib/settings-review";
import DashboardClient from "./dashboard-client";

/**
 * The dashboard renders on the server.
 *
 * It used to render an empty shell and let a client loader fetch
 * /api/dashboard-data after hydration, so a hover-warmed cache could hydrate
 * instantly. That was fast for one entry path and slow for every other one: a
 * cold load — bookmark, login redirect, refresh, typed URL — paid HTML, then
 * the JS bundle, then hydration, then a second server round trip, before any
 * data existed. The database work is about a millisecond; nearly all of that
 * time was the shape.
 *
 * Fetching here collapses it to one round trip. On a client navigation the
 * page you came from stays on screen under the top progress bar while this
 * awaits (there is deliberately no loading.tsx — see the note in
 * src/lib/route-skeleton.ts), and DashboardClient's ContentReveal finishes the
 * bar when it mounts (which is why the loader's signalRoutePageReady call is
 * not needed here — that exists for pages that mount ContentReveal only after
 * a fetch).
 *
 * Warm in-app navigation is still warm: the nav bar's router.prefetch() on
 * hover now warms the RSC payload *including* this data, which is what the
 * bespoke client cache was doing by hand.
 */
export default async function DashboardPage() {
  // getAuthUser, not auth(): the JWT role is cached for ROLE_REFRESH_TTL_MS, so
  // a user deleted from the tenant database would keep whatever role their
  // token last recorded. This resolves the row and returns null once membership
  // is gone, which downgrades the caller to the public view. The API route this
  // replaces made the same choice for the same reason.
  const user = await getAuthUser();

  // A platform-admin session is not a district session: send it to this
  // district's sign-in, not to /platform (src/lib/platform-landing.ts).
  if (user?.role === "PLATFORM_ADMIN") {
    const slug = await getTenantSlug();
    redirect(
      slug
        ? districtDoorFor(slug, `/${slug}/dashboard`)
        : platformSessionLanding((await cookies()).get(HOME_DISTRICT_COOKIE)?.value)
    );
  }
  // READER has no dashboard — they land on the published archive.
  if (user?.role === "READER") {
    const slug = await getTenantSlug();
    redirect(slug ? `/${slug}/archive` : "/archive");
  }

  const role = (user?.role ?? "PUBLIC") as Role;

  const sixtyDaysAgo = new Date();
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
  const dateFrom = sixtyDaysAgo.toISOString().slice(0, 10);
  // The Archive tab lists meetings that have happened. A published meeting
  // still to come is in the hero, so it is left out here rather than taking
  // one of the five rows. The client drops today's, by the viewer's own date.
  const dateTo = new Date().toISOString().slice(0, 10);

  // Only superusers get the in-dashboard Archive tab, so nobody else pays for
  // the second query.
  const isSuperuser = role === "SUPERUSER";
  const tenantCtx = await getTenantContext().catch(
    () => ({ id: null, plan: "DEFAULT" as const })
  );
  const canRequestCall =
    !!user &&
    (role === "SUPERUSER" || role === "ADMIN" || role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER");
  // The new-district settings review: superusers only, skipped outright while
  // this browser has it snoozed so a hidden banner costs no queries.
  const reviewTenantId = isSuperuser ? tenantCtx.id : null;
  const jar = await cookies();
  const reviewSnoozed =
    !!reviewTenantId &&
    isSettingsReviewSnoozed(
      jar.get(SETTINGS_REVIEW_SNOOZE_COOKIE)?.value,
      reviewTenantId
    );
  const reviewCollapsed =
    !!reviewTenantId &&
    isSettingsReviewCollapsed(
      jar.get(SETTINGS_REVIEW_COLLAPSED_COOKIE)?.value,
      reviewTenantId
    );
  const [meetings, recentArchived, capabilities, recentActiveUsers, callPhone, settingsReviewSummary, callStatuses, firstVisit] = await Promise.all([
    getDashboardMeetings(user),
    isSuperuser
      ? getArchivedMeetings({ limit: 5, dateFrom, dateTo }, user)
      : Promise.resolve({ meetings: [] as ArchiveSearchResult[], totalCount: 0 }),
    // Resolved here rather than fetched from /api/config/public after mount.
    // These three decide whether a meeting row shows its Podcast, Summary and
    // Packet affordances; learning them from a post-hydration fetch meant the
    // dashboard painted every row without them and then popped them in. One
    // batched capability resolve, on a request that is already open.
    getToolsVisibilityWithStates(tenantCtx.id, tenantCtx.plan, user?.email).catch(
      () => null
    ),
    isSuperuser
      ? getRecentActiveUsers().catch((err) => {
          console.error("[/dashboard] recent active users failed:", err);
          return [] as RecentActiveUser[];
        })
      : Promise.resolve([] as RecentActiveUser[]),
    // The number on file, so the Call me dialog opens with it filled in instead
    // of fetching it after it opens.
    loadCallPhone(user),
    // A failure just leaves the banner off; it is a nudge, not a gate.
    reviewTenantId && !reviewSnoozed
      ? getTenantDb()
          .then((db) => loadSettingsReview(db, reviewTenantId, tenantCtx.plan))
          .catch((err) => {
            console.error("[/dashboard] settings review failed:", err);
            return null;
          })
      : Promise.resolve(null as SettingsReviewSummary | null),
    // Which meeting statuses get a Call tile for this viewer: superusers every
    // stage, board members the ones they can open (REVIEW follows the district's
    // preview audience). Resolved here so the tile decides on first paint, and
    // inside this batch so its settings read overlaps the meeting queries
    // instead of running before them.
    canRequestCall
      ? getReviewPreviewAudience().then((audience) => phoneBriefingStatuses(role, audience))
      : Promise.resolve([] as ReturnType<typeof phoneBriefingStatuses>),
    // A superuser who has not finished the dashboard tour is on their first
    // visit: the review tile starts collapsed so the tour can open it (its last
    // step). Left false on any failure — an open tile is the old behaviour.
    reviewTenantId && user && !reviewSnoozed
      ? getTenantDb()
          .then((db) =>
            db.query.tourCompletions.findFirst({
              where: and(
                eq(tourCompletions.userId, user.id),
                eq(tourCompletions.tourId, "dashboard")
              ),
            })
          )
          .then((row) => !row)
          .catch(() => false)
      : Promise.resolve(false),
  ]);

  return (
    <DashboardClient
      meetings={meetings}
      role={role}
      recentArchived={recentArchived.meetings}
      aiItemSummaryEnabled={capabilities?.tools.aiItemSummaryEnabled ?? false}
      aiPodcastEnabled={capabilities?.tools.aiPodcastEnabled ?? false}
      aiPhoneBriefingEnabled={capabilities?.tools.aiPhoneBriefingEnabled ?? false}
      phoneBriefingStatuses={callStatuses}
      callPhone={callPhone}
      recentActiveUsers={recentActiveUsers}
      settingsReview={
        settingsReviewSummary && reviewTenantId
          ? {
              summary: settingsReviewSummary,
              tenantId: reviewTenantId,
              initiallyCollapsed: reviewCollapsed || firstVisit,
            }
          : null
      }
      // New on every server render, so the client can tell a fresh payload from
      // one the router cache replayed. See the revalidation effect in
      // DashboardClient.
      renderId={crypto.randomUUID()}
    />
  );
}
