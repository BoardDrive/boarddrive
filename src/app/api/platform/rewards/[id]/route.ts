import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { helpVideoRewards } from "@/lib/db/control-schema";
import { getPlatformSettings } from "@/lib/settings";
import { earnedThisYearCents, getRewardConfig } from "@/lib/help/rewards";
import { MAX_REWARD_CENTS, overYearlyCap } from "@/lib/help/reward-config";
import { createTremendousOrder } from "@/lib/rewards/tremendous";

// POST /api/platform/rewards/[id] { action: "send" | "decline" }
//
// The only place a help-video gift card costs money. Send orders it from
// Tremendous, keyed by this row's id so a repeat cannot pay twice; Decline
// closes it without paying (its videos stay spent).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;
  const adminEmail = result.user.email;

  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  if (body.action !== "send" && body.action !== "decline") {
    return NextResponse.json({ error: "action must be send or decline" }, { status: 400 });
  }

  const db = getControlDb();
  const [reward] = await db.select().from(helpVideoRewards).where(eq(helpVideoRewards.id, id));
  if (!reward) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const open = ["ELIGIBLE", "HELD_CAP", "FAILED"];
  if (!open.includes(reward.status)) {
    return NextResponse.json({ error: `Already ${reward.status.toLowerCase()}` }, { status: 409 });
  }

  const now = new Date();
  if (body.action === "decline") {
    await db
      .update(helpVideoRewards)
      .set({ status: "DECLINED", decidedByEmail: adminEmail, decidedAt: now, updatedAt: now })
      .where(and(eq(helpVideoRewards.id, id), inArray(helpVideoRewards.status, open)));
    return NextResponse.json({ data: { status: "DECLINED" } });
  }

  const cfg = await getRewardConfig();
  if (!cfg.enabled) {
    return NextResponse.json({ error: "Help-video gift cards are switched off" }, { status: 409 });
  }
  if (reward.amountCents < 100 || reward.amountCents > MAX_REWARD_CENTS) {
    return NextResponse.json({ error: "Amount is outside the allowed range" }, { status: 409 });
  }
  // Re-checked at send time: other cards may have gone out since this one was
  // earned. This row's own amount is excluded (it is in the total only while
  // ELIGIBLE), so compare against what else has been earned.
  const earned = await earnedThisYearCents(reward.email, now);
  const others = earned - (reward.status === "ELIGIBLE" ? reward.amountCents : 0);
  if (overYearlyCap(others, reward.amountCents, cfg.annualCapCents)) {
    return NextResponse.json(
      { error: "This would put them over the yearly limit. Send it in January, or decline it." },
      { status: 409 }
    );
  }

  const keys = await getPlatformSettings([
    "tremendousApiKey",
    "tremendousFundingSourceId",
    "tremendousCampaignId",
  ]);
  if (!keys.tremendousApiKey || !keys.tremendousFundingSourceId || !keys.tremendousCampaignId) {
    return NextResponse.json({ error: "Tremendous is not configured" }, { status: 503 });
  }

  try {
    const order = await createTremendousOrder({
      apiKey: keys.tremendousApiKey,
      fundingSourceId: keys.tremendousFundingSourceId,
      campaignId: keys.tremendousCampaignId,
      externalId: reward.id,
      amountCents: reward.amountCents,
      recipient: { name: reward.name, email: reward.email },
    });
    await db
      .update(helpVideoRewards)
      .set({
        status: "SENT",
        tremendousOrderId: order.orderId,
        error: null,
        decidedByEmail: adminEmail,
        decidedAt: now,
        updatedAt: now,
      })
      .where(eq(helpVideoRewards.id, id));
    return NextResponse.json({ data: { status: "SENT", orderId: order.orderId } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/platform/rewards] send failed:", err);
    await db
      .update(helpVideoRewards)
      .set({ status: "FAILED", error: message.slice(0, 1000), updatedAt: now })
      .where(eq(helpVideoRewards.id, id));
    return NextResponse.json({ error: `Tremendous refused the order: ${message}` }, { status: 502 });
  }
}
