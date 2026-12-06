import { NextResponse } from "next/server";
import { getMeetingForBuilder } from "@/lib/db/queries";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import {
  getToolsVisibilityConfig,
  type ToolsVisibilityConfig,
} from "@/lib/tools-config";
import { AI_REVIEW_ROLES, AGENDA_EDITOR_ROLES } from "@/lib/permissions";
import type { Role } from "@/lib/types";
import { warmHead } from "@/lib/warm-head";

// Roles allowed into the agenda editor — mirrors EDITOR_ROLES in
// src/app/meetings/[id]/edit/page.tsx so warm (prefetched) and cold loads
// resolve to identical data and identical access rules.
const EDITOR_ROLES = AGENDA_EDITOR_ROLES;

/** Same gate the quality-review routes apply — superusers only. */
const REVIEW_ROLES: readonly Role[] = AI_REVIEW_ROLES;

export type MeetingEditData = {
  meeting: NonNullable<Awaited<ReturnType<typeof getMeetingForBuilder>>>;
  /** Seeds the editor's Tools menu — see getToolsVisibilityConfig. */
  toolsConfig: ToolsVisibilityConfig;
  /**
   * Whether the Quality Review edge tab may show — capability + role. Same
   * two conditions the item editor answers, so the tab does not appear for
   * someone the panel would refuse. Shown even before a review has been run.
   */
  qualityReviewAvailable: boolean;
};

// Answers <ReturnWarmup />'s warm-up without running GET (src/lib/warm-head.ts).
export const HEAD = warmHead;

/**
 * GET /api/meetings/[id]/edit-data
 *
 * Returns the Meeting payload the editor hydrates from plus the Tools-menu
 * visibility config, so the one round-trip (hover-prefetched from the
 * dashboard) carries everything the editor needs to paint. The edit page
 * itself is a static client shell that does no server work — this route is
 * also where its access rule is enforced.
 *
 * It used to also carry minutes status, which is SIX further queries (a
 * meeting lookup, then five across sections+items, itemMinutes,
 * sectionMinutes, jobs and minutesFiles) for subtitle text inside the Tools
 * menu — a menu that is closed on arrival, and that re-fetches the same status
 * from /api/meetings/[id]/minutes-status whenever it opens. Six queries
 * contending for a three-connection pool, on the single request the editor
 * blocks its first paint on, to prefetch something optional. The menu now
 * starts that fetch itself once the page is idle.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  // getAuthUser, not auth(): the JWT's role claim is only refreshed every
  // ROLE_REFRESH_TTL_MS, so gating on it would keep the editor open to a user
  // demoted or deleted up to an hour ago. This re-reads the row from the
  // tenant database on every call and returns null when it is gone.
  const user = await getAuthUser();

  if (!user || !EDITOR_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Same fallbacks the old server-rendered edit page used: a missing tenant
  // context resolves every tools flag to false rather than failing the load.
  // These read request headers, not the database, so they're effectively free.
  const [tenantId, plan] = await Promise.all([
    getTenantId().catch(() => null),
    getTenantPlan().catch(() => "DEFAULT" as const),
  ]);

  // Meeting + tools are independent — run them concurrently so this blocking
  // round trip costs one DB latency, not two.
  const [meeting, toolsConfig] = await Promise.all([
    getMeetingForBuilder(id, user).catch((err): null => {
      // 404 below rather than substituting demo fixtures — a lookup failure
      // (typically a missing tenant context) must not feed fabricated agenda
      // content into the meeting builder.
      console.error("[/api/meetings/[id]/edit-data] meeting lookup failed:", err);
      return null;
    }),
    // user.email drives the beta tester allowlists (command bar, phone briefing); every
    // other flag in here is district-wide.
    getToolsVisibilityConfig(tenantId, plan, user.email, id).catch(
      (err): ToolsVisibilityConfig | null => {
        console.error("[/api/meetings/[id]/edit-data] tools config failed:", err);
        return null;
      },
    ),
  ]);

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }
  if (!toolsConfig) {
    return NextResponse.json(
      { error: "Failed to load editor config" },
      { status: 500 },
    );
  }

  const data: MeetingEditData = {
    meeting,
    toolsConfig,
    qualityReviewAvailable:
      toolsConfig.aiMeetingFeedbackEnabled && REVIEW_ROLES.includes(user.role),
  };
  return NextResponse.json({ data });
}
