import { NextResponse } from "next/server";
import { getBillingRecord, refreshSubscription, saveBillingRecord } from "@/ee";
import { requirePlatformBilling } from "@/lib/billing/guard";
import {
  getPricingGroup,
  pricingGroupForTenant,
  setTenantPricingGroup,
} from "@/lib/billing/pricing-groups";

/** GET — one district's billing row, for the platform Billing page. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { tenantId } = await params;
  const [record, pricingGroup] = await Promise.all([
    getBillingRecord(tenantId),
    pricingGroupForTenant(tenantId),
  ]);
  return NextResponse.json(
    { record, pricingGroup },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * PATCH — pin a district's tier, move it onto a pricing group, or re-read its
 * subscription from Stripe.
 *
 * Pinning is for a tier agreed by contract rather than bought: without it a
 * stale self-serve subscription would demote the district the next time Stripe
 * sent an event about it. No district needs it yet. `refresh` is the manual
 * reconcile for a webhook missed while the deployment was down.
 *
 * `pricingGroupId` is how a district joins a county co-op (`null` returns it to
 * list pricing). It changes what the district is QUOTED and what its next
 * checkout or plan change references — never what it is being charged today,
 * because a live subscription holds its own price id. Repricing an existing
 * subscriber means a plan change, and Stripe is the only thing that can make
 * one.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { tenantId } = await params;
  const body = await request.json().catch(() => ({}));
  const { planLocked, pricingGroupId, refresh } = body as {
    planLocked?: unknown;
    pricingGroupId?: unknown;
    refresh?: unknown;
  };

  if (typeof planLocked === "boolean") {
    await saveBillingRecord(tenantId, { planLocked });
  }

  if (pricingGroupId !== undefined) {
    if (pricingGroupId === null) {
      await setTenantPricingGroup(tenantId, null);
    } else if (typeof pricingGroupId === "string" && pricingGroupId.length > 0) {
      // Checked before the write rather than left to the foreign key: a bad id
      // should say which thing was not found, not surface a constraint error.
      if (!(await getPricingGroup(pricingGroupId))) {
        return NextResponse.json({ error: "No such pricing group." }, { status: 404 });
      }
      await setTenantPricingGroup(tenantId, pricingGroupId);
    } else {
      return NextResponse.json(
        { error: "pricingGroupId must be a group id or null." },
        { status: 400 }
      );
    }
  }

  if (refresh === true) {
    try {
      const done = await refreshSubscription(tenantId);
      if (!done) {
        return NextResponse.json(
          { error: "This district has no subscription to refresh." },
          { status: 404 }
        );
      }
    } catch (err) {
      console.error("[/api/platform/billing/tenants/[id]] refresh failed:", err);
      return NextResponse.json({ error: "Could not reach Stripe." }, { status: 502 });
    }
  }

  const [record, pricingGroup] = await Promise.all([
    getBillingRecord(tenantId),
    pricingGroupForTenant(tenantId),
  ]);
  return NextResponse.json({ record, pricingGroup });
}
