import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, meetingSummaries } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getReviewPreviewAudience, hideAiForViewer, meetingHiddenFromViewer } from "@/lib/db/queries";
import type { Role, SummaryVersion } from "@/lib/types";

// Who may read a stored meeting narrative. It is AI output about the whole
// meeting, so it cannot be cut down to one author's items the way the item
// views are: STAFF (who on an unpublished meeting see only their own items)
// and READER (who see no AI content at all) are left out entirely.
const SUMMARY_ROLES: Role[] = [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
];
const ADMIN_TIER: ReadonlySet<Role> = new Set<Role>(["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"]);

// GET /api/meetings/[id]/summary?version=PUBLIC|BOARD
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireRole(...SUMMARY_ROLES);
  if ("response" in authResult) return authResult.response;
  const { user } = authResult;
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true, status: true, aiSummaryVisibleToBoard: true },
  });

  if (!meeting || meetingHiddenFromViewer(meeting.status, user, await getReviewPreviewAudience())) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // The same AI rules the summary PDF applies: AI-blind viewers get nothing,
  // and the board reads AI summaries only once an admin has shared them.
  // Without these, a board member read summaries an admin had hidden from the
  // board, and READER / STAFF read them outright.
  if (
    hideAiForViewer(user, meeting.status) ||
    (!ADMIN_TIER.has(user.role as Role) && !meeting.aiSummaryVisibleToBoard)
  ) {
    return NextResponse.json({ error: "Summary not available" }, { status: 404 });
  }

  const requestedVersion = request.nextUrl.searchParams.get("version") as SummaryVersion | null;
  const version: SummaryVersion = requestedVersion === "BOARD" ? "BOARD" : "PUBLIC";

  const summary = await db.query.meetingSummaries.findFirst({
    where: and(
      eq(meetingSummaries.meetingId, id),
      eq(meetingSummaries.version, version)
    ),
  });

  if (!summary) {
    return NextResponse.json({ error: "Summary not available" }, { status: 404 });
  }

  return NextResponse.json({
    data: {
      id: summary.id,
      meetingId: summary.meetingId,
      version: summary.version,
      content: summary.content,
      generatedAt: summary.generatedAt.toISOString(),
    },
  });
}
