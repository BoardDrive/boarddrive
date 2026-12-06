import { NextResponse } from "next/server";
import { createCheckoutSession } from "@/ee";
import { billingPageUrl, requireBilling } from "@/lib/billing/guard";
import { FREE_PLAN, isBillingInterval, isPlan, isSelfServePlan } from "@/lib/billing/plans";
import { getBillingRecord } from "@/ee";

/**
 * POST /api/billing/checkout — start a hosted Stripe Checkout for a district
 * that has no live subscription yet.
 *
 * A district that already subscribes goes through `/api/billing/change-plan`
 * instead: Checkout would create a SECOND subscription and bill them twice.
 */
export async function POST(request: Request) {
  const gate = await requireBilling();
  if ("response" in gate) return gate.response;
  const { tenantId, user } = gate;

  const body = await request.json().catch(() => ({}));
  const { plan, interval } = body as { plan?: unknown; interval?: unknown };

  if (!isPlan(plan) || !isSelfServePlan(plan) || plan === FREE_PLAN) {
    return NextResponse.json(
      { error: "Choose the BoardDrive plan." },
      { status: 400 }
    );
  }
  if (!isBillingInterval(interval)) {
    return NextResponse.json(
      { error: "Choose monthly or annual billing." },
      { status: 400 }
    );
  }

  const record = await getBillingRecord(tenantId);
  if (record?.stripeSubscriptionId && record.status !== "canceled") {
    return NextResponse.json(
      { error: "This district already has a subscription. Change the plan instead." },
      { status: 409 }
    );
  }

  try {
    const url = await createCheckoutSession({
      tenantId,
      plan,
      interval,
      email: user.email,
      successUrl: await billingPageUrl("?checkout=success"),
      cancelUrl: await billingPageUrl("?checkout=cancelled"),
    });
    return NextResponse.json({ url });
  } catch (err) {
    console.error("[/api/billing/checkout] failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not start checkout." },
      { status: 500 }
    );
  }
}
