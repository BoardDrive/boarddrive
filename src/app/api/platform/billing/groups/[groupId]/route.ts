import { NextResponse } from "next/server";
import {
  deletePricingGroup,
  getPricingGroup,
  updatePricingGroup,
} from "@/lib/billing/pricing-groups";
import { requirePlatformBilling } from "@/lib/billing/guard";
import { validateGroupPricing } from "@/lib/billing/plans";

/** GET — one pricing group. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { groupId } = await params;
  const group = await getPricingGroup(groupId);
  if (!group) return NextResponse.json({ error: "No such pricing group." }, { status: 404 });
  return NextResponse.json({ group }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * PATCH — rename a group or change its rates.
 *
 * The slug is deliberately NOT editable: it is baked into the Stripe price-map
 * keys of every price already minted for this group, so changing it would
 * orphan them — the old prices would stay live and resolvable while every
 * member's next checkout failed for want of a price under the new slug.
 * Renaming is what the `name` field is for; a genuinely different arrangement
 * is a different group.
 *
 * Rates land in our table only. Stripe prices are immutable, so a new rate does
 * nothing until the catalog is synced — `GET /api/platform/billing` reports
 * that gap, and the Billing page says so.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { groupId } = await params;
  const body = await request.json().catch(() => ({}));
  const { name, annualCents } = body as { name?: unknown; annualCents?: unknown };

  const patch: { name?: string; annualCents?: Record<string, number> } = {};

  if (name !== undefined) {
    if (typeof name !== "string" || name.trim().length === 0) {
      return NextResponse.json({ error: "A name is required." }, { status: 400 });
    }
    patch.name = name.trim();
  }

  if (annualCents !== undefined) {
    const invalid = validateGroupPricing(annualCents);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
    // An empty map is the way to put a group back on list pricing for every
    // tier; the next sync retires the prices it had.
    patch.annualCents = annualCents as Record<string, number>;
  }

  const group = await updatePricingGroup(groupId, patch);
  if (!group) return NextResponse.json({ error: "No such pricing group." }, { status: 404 });
  return NextResponse.json({ group });
}

/**
 * DELETE — dissolve a group.
 *
 * Members fall back to list pricing (`ON DELETE SET NULL` on
 * `tenants.pricing_group_id`) for what they buy NEXT. A district already
 * subscribed keeps paying the price its subscription references until it
 * changes plan — standard Stripe grandfathering, and the reason this is safe
 * to do without warning anyone's finance office.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { groupId } = await params;
  const deleted = await deletePricingGroup(groupId);
  if (!deleted) return NextResponse.json({ error: "No such pricing group." }, { status: 404 });
  return NextResponse.json({ status: "success" });
}
