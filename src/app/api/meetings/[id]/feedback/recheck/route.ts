import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { requireRole } from "@/lib/api-auth";
import { AI_REVIEW_ROLES } from "@/lib/permissions";
import { requireFeature } from "@/lib/features-server";
import { AI_BUCKET, requireAiQuota } from "@/lib/ai-quota";
import { getTenantId } from "@/lib/tenant";
import { itemFeedbackRecheckWorkflow } from "@/ee";
import { loadFeedback } from "@/lib/meeting-feedback-data";

export const maxDuration = 120;

// POST /api/meetings/[id]/feedback/recheck — re-review one item and replace
// just that item's findings in the stored review. Body: { itemId }.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const auth = await requireRole(...AI_REVIEW_ROLES);
  if ("response" in auth) return auth.response;

  const gate = await requireFeature("aiMeetingFeedbackEnabled", { meetingId: (await params).id });
  if (gate) return gate;

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const itemId = body.itemId;
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 64) {
    return NextResponse.json({ error: "itemId is required" }, { status: 400 });
  }

  // One small run on a single item: one unit, against two for a full review.
  const quota = await requireAiQuota(AI_BUCKET, 1);
  if (quota) return quota;

  try {
    const done = await itemFeedbackRecheckWorkflow({
      meetingId: id,
      itemId,
      tenantId,
      actor: { userId: auth.user.id, label: auth.user.email ?? auth.user.name ?? auth.user.id },
    });
    if (!done) {
      return NextResponse.json(
        { error: "That item is not in this meeting's review. Run the full review first." },
        { status: 404 }
      );
    }
    const data = await loadFeedback(await getTenantDb(tenantId), id);
    if (!data) {
      console.error(`[/api/meetings/[id]/feedback/recheck] meeting ${id}: re-check ran but could not be loaded`);
      return NextResponse.json({ error: "The re-check ran but could not be loaded." }, { status: 500 });
    }
    return NextResponse.json({ data });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/meetings/[id]/feedback/recheck] failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
