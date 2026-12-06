import { NextResponse } from "next/server";
import { changePlan } from "@/ee";
import { requireBilling } from "@/lib/billing/guard";
import { FREE_PLAN, isBillingInterval, isPlan, isSelfServePlan } from "@/lib/billing/plans";
import { getTenantPlan } from "@/lib/tenant";

/**
 * POST /api/billing/change-plan — move a subscribed district to another tier
 * or interval.
 *
 * Upgrades take effect immediately with proration; downgrades and a move to
 * the free tier take effect at period end. The response says which happened so
 * the page can tell the district rather than leaving them to guess.
 */
export async function POST(request: Request) {
  const gate = await requireBilling();
  if ("response" in gate) return gate.response;
  const { tenantId } = gate;

  const body = await request.json().catch(() => ({}));
  const { plan, interval } = body as { plan?: unknown; interval?: unknown };

  if (!isPlan(plan) || !isSelfServePlan(plan)) {
    return NextResponse.json(
      { error: "Choose Free or the BoardDrive plan." },
      { status: 400 }
    );
  }
  // The interval is irrelevant when cancelling down to the free tier, but a
  // paid tier always needs one.
  if (plan !== FREE_PLAN && !isBillingInterval(interval)) {
    return NextResponse.json({ error: "Choose monthly or annual billing." }, { status: 400 });
  }

  try {
    const currentPlan = await getTenantPlan();
    const result = await changePlan(
      tenantId,
      currentPlan,
      plan,
      isBillingInterval(interval) ? interval : "year"
    );
    return NextResponse.json({ change: result });
  } catch (err) {
    console.error("[/api/billing/change-plan] failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not change the plan." },
      { status: 500 }
    );
  }
}
