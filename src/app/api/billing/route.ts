import { NextResponse } from "next/server";
import { getBillingSummary, stripeConfigured } from "@/ee";
import { requireRole } from "@/lib/api-auth";
import { billingAvailable } from "@/lib/billing/guard";
import { getTenantContext } from "@/lib/tenant";

/**
 * GET /api/billing — what this district is on, what it would cost to change,
 * and what changes next.
 *
 * The one billing route that does NOT go through `requireBilling()`: a
 * district whose deployment has no Stripe key yet should still see their plan
 * and a "payments aren't set up" note, rather than a 503 where the page should
 * be. Everything that spends money is gated properly.
 */
export async function GET() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId) {
    return NextResponse.json({ error: "No district context." }, { status: 400 });
  }

  if (!billingAvailable()) {
    return NextResponse.json({
      summary: {
        configured: false,
        plan,
        interval: null,
        status: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        hasSubscription: false,
        planLocked: false,
        pending: null,
        pricingGroup: null,
        items: null,
        quotes: [],
      },
    });
  }

  try {
    const configured = await stripeConfigured();
    const summary = await getBillingSummary(tenantId, plan, configured);
    return NextResponse.json({ summary }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[/api/billing] failed:", err);
    return NextResponse.json({ error: "Could not load billing." }, { status: 500 });
  }
}
