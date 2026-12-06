import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { helpVideoRewards, tenants } from "@/lib/db/control-schema";

// GET /api/platform/rewards — every help-video gift card, newest first, for
// the approval queue on /platform/rewards.
export async function GET() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const rows = await getControlDb()
    .select({
      id: helpVideoRewards.id,
      district: tenants.name,
      districtSlug: tenants.slug,
      name: helpVideoRewards.name,
      email: helpVideoRewards.email,
      amountCents: helpVideoRewards.amountCents,
      videosCounted: helpVideoRewards.videosCounted,
      status: helpVideoRewards.status,
      tremendousOrderId: helpVideoRewards.tremendousOrderId,
      error: helpVideoRewards.error,
      decidedByEmail: helpVideoRewards.decidedByEmail,
      decidedAt: helpVideoRewards.decidedAt,
      createdAt: helpVideoRewards.createdAt,
    })
    .from(helpVideoRewards)
    .innerJoin(tenants, eq(tenants.id, helpVideoRewards.tenantId))
    .orderBy(desc(helpVideoRewards.createdAt))
    .limit(500);

  return NextResponse.json({ data: rows }, { headers: { "Cache-Control": "no-store" } });
}
