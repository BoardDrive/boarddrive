import { NextResponse } from "next/server";
import {
  checkStripeWebhook,
  getItemPriceMap,
  getItemPricing,
  setItemPricing,
  stripeConfigured,
  stripeIsTestMode,
} from "@/ee";
import { requirePlatformBilling } from "@/lib/billing/guard";
import { listPricingGroups } from "@/lib/billing/pricing-groups";
import {
  centsForInterval,
  GROUP_PRICED_ITEM,
  groupPlanCents,
  isBillingItem,
  itemPriceMapKey,
  SOLD_ITEMS,
} from "@/lib/billing/plans";

/**
 * GET /api/platform/billing — is Stripe wired up, what does the plan cost,
 * and does the Stripe catalog currently match that number?
 *
 * The `stale` flag is the useful part: Stripe prices are immutable, so an
 * edited list price does nothing until the catalog is synced. Showing that
 * gap is what stops a platform admin believing they raised a price when they
 * only raised the number we quote.
 */
export async function GET() {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const [configured, testMode, pricing, priceMap, groups, webhookCheck] = await Promise.all([
    stripeConfigured(),
    stripeIsTestMode(),
    getItemPricing(),
    getItemPriceMap(),
    listPricingGroups(),
    checkStripeWebhook(),
  ]);

  // An item priced at zero is not sold, so it has no price to be missing.
  const catalog = SOLD_ITEMS.filter((item) => pricing[item] > 0).flatMap((item) =>
    (["month", "year"] as const).map((interval) => ({
      item,
      interval,
      unitAmount: centsForInterval(pricing[item], interval),
      priceId: priceMap[itemPriceMapKey(item, interval)] ?? null,
      groupSlug: null as string | null,
    }))
  );

  /*
   * A co-op rate is stale on exactly the same terms as a list price, so it is
   * reported through the same `stale` flag. A group whose rate equals the list
   * price is not a gap — `syncCatalog` deliberately mints no duplicate price
   * for it.
   */
  const groupCatalog = groups.flatMap((group) => {
    const rate = groupPlanCents(group.annualCents);
    if (rate == null || rate === pricing[GROUP_PRICED_ITEM]) return [];
    return (["month", "year"] as const).map((interval) => ({
      item: GROUP_PRICED_ITEM,
      interval,
      unitAmount: centsForInterval(rate, interval),
      priceId: priceMap[itemPriceMapKey(GROUP_PRICED_ITEM, interval, group.slug)] ?? null,
      groupSlug: group.slug as string | null,
    }));
  });

  return NextResponse.json(
    {
      configured,
      testMode,
      webhookCheck,
      pricing,
      catalog,
      groups,
      groupCatalog,
      stale: [...catalog, ...groupCatalog].some((entry) => !entry.priceId),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * PUT /api/platform/billing — set the annual list price of the item on sale.
 * Does not touch Stripe; sync the catalog after. A retired item's key is
 * ignored: it is not sold, so it has no list price to set.
 */
export async function PUT(request: Request) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const body = await request.json().catch(() => ({}));
  const pricing = (body as { pricing?: unknown }).pricing;
  if (!pricing || typeof pricing !== "object") {
    return NextResponse.json({ error: "Expected a pricing object." }, { status: 400 });
  }

  const cleaned: Record<string, number> = {};
  for (const [item, value] of Object.entries(pricing as Record<string, unknown>)) {
    if (!isBillingItem(item) || !SOLD_ITEMS.includes(item)) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      return NextResponse.json(
        { error: `Price for ${item} must be a whole number of cents, zero or more.` },
        { status: 400 }
      );
    }
    cleaned[item] = value;
  }

  await setItemPricing(cleaned);
  return NextResponse.json({ pricing: await getItemPricing() });
}
