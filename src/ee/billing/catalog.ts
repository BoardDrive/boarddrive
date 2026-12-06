/**
 * The Stripe product/price catalog — created and kept current from code.
 *
 * What is sold is ONE item, `ALL` — the whole product (docs/addon-pricing.md
 * §0) — as one Stripe product with a yearly and a monthly price, so a new
 * subscription carries one line. The retired add-on items (Core, Public
 * Portal, Pro) are still READ: their price ids stay in the map, under
 * `archived:` once the sync retires them, so a district subscribed to them
 * keeps resolving to what it paid for.
 *
 * Prices in Stripe are immutable: changing what an item costs means creating a
 * new price and archiving the old one. That is exactly why the catalog is
 * synced rather than hand-entered. `syncCatalog()` is idempotent — it reuses
 * the product and price it already created when the amount still matches, and
 * only mints a new price when the number actually changed. Archiving a price
 * does NOT change what existing subscribers pay; that is Stripe's
 * grandfathering, and the reason a price change is safe to run at any time.
 *
 * Three platform settings hold the result:
 *   stripeItemPricing     — { "ALL": 400000 } annual list-price overrides
 *   stripeItemProductMap  — { "ALL": "prod_…", "CORE": "prod_…" (legacy) }
 *   stripeItemPriceMap    — { "ALL:year": "price_…", "group:x:ALL:year": … }
 *
 * New keys, deliberately, rather than the per-tier `stripePriceMap` /
 * `stripeProductMap` / `stripePlanPricing` this replaced: their "PRO" is a
 * whole tier, and reading it as the Pro add-on would quote and grant the wrong
 * thing. The old price map is still READ (`legacyPlanForPriceId`) so a
 * subscription bought on the old ladder keeps resolving to its tier.
 */
import type Stripe from "stripe";
import type { Plan } from "@/lib/types";
import { getPlatformSetting, setPlatformSetting } from "@/lib/settings";
import {
  applyGroupPricing,
  barePriceMapKey,
  centsForInterval,
  GROUP_PRICED_ITEM,
  groupPlanCents,
  isBillingItem,
  ITEM_LABELS,
  itemPriceMapKey,
  itemsForPlan,
  LEGACY_ITEMS,
  resolveItemPricing,
  SOLD_ITEMS,
  type BillingInterval,
  type BillingItem,
} from "@/lib/billing/plans";
import { listPricingGroups, type PricingGroupRow } from "@/lib/billing/pricing-groups";
import { requireStripe } from "./stripe";

const PRODUCT_MAP_KEY = "stripeItemProductMap";
const PRICE_MAP_KEY = "stripeItemPriceMap";
const PRICING_KEY = "stripeItemPricing";
/** The retired per-tier price map. Read only, for subscriptions bought on it. */
const LEGACY_PRICE_MAP_KEY = "stripePriceMap";

const INTERVALS: readonly BillingInterval[] = ["month", "year"];
const LEGACY_PLANS: readonly Plan[] = ["LITE", "DEFAULT", "PRO"];

async function readMap(key: string): Promise<Record<string, string>> {
  const raw = await getPlatformSetting(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Annual list price per item, platform overrides applied. */
export async function getItemPricing(): Promise<Record<BillingItem, number>> {
  return resolveItemPricing(await getPlatformSetting(PRICING_KEY));
}

/**
 * What one district is quoted per item: the list prices, with its pricing
 * group's negotiated rate in place of the plan's. Takes the group ROW so a
 * caller that already read it does not read it twice.
 */
export async function getItemPricingForGroup(
  group: PricingGroupRow | null
): Promise<Record<BillingItem, number>> {
  const base = await getItemPricing();
  return group ? applyGroupPricing(base, group.annualCents) : base;
}

/** Overwrite the annual item list prices. Does not touch Stripe — run `syncCatalog()` after. */
export async function setItemPricing(pricing: Record<string, number>): Promise<void> {
  await setPlatformSetting(PRICING_KEY, JSON.stringify(pricing));
}

export async function getItemPriceMap(): Promise<Record<string, string>> {
  return readMap(PRICE_MAP_KEY);
}

/**
 * The Stripe price ids one district buys `plan` at, one per item, or the
 * items that have no price yet.
 *
 * The plan uses the district's group price when its group has negotiated a
 * rate different from list — and deliberately does **not** fall back to the
 * list price when that group price is missing. Falling back would quietly
 * bill a co-op district the list price they negotiated their way out of, and
 * the first anyone heard of it would be the invoice; the caller refuses the
 * checkout and says to sync the catalog instead.
 */
export async function priceIdsForPlan(
  plan: Plan,
  interval: BillingInterval,
  group: PricingGroupRow | null
): Promise<{ ok: true; priceIds: Record<string, string> } | { ok: false; missing: BillingItem[] }> {
  const items = itemsForPlan(plan) ?? [];
  const map = await getItemPriceMap();
  const listPricing = await getItemPricing();
  const groupRate = group ? groupPlanCents(group.annualCents) : null;
  const useGroupRate =
    !!group && groupRate != null && groupRate !== listPricing[GROUP_PRICED_ITEM];

  const priceIds: Record<string, string> = {};
  const missing: BillingItem[] = [];
  for (const item of items) {
    const key =
      item === GROUP_PRICED_ITEM && useGroupRate
        ? itemPriceMapKey(item, interval, group!.slug)
        : itemPriceMapKey(item, interval);
    const id = map[key];
    if (id) priceIds[item] = id;
    else missing.push(item);
  }
  return missing.length === 0 ? { ok: true, priceIds } : { ok: false, missing };
}

/**
 * Reverse the item price map: which item and interval does this Stripe price
 * mean? The webhook reads every line of a subscription through this, so it has
 * to keep working for archived prices — hence the map retains historical
 * entries under an `archived:` prefix. A group price is the SAME item at a
 * different number, so both prefixes are stripped before the item is read.
 */
export async function itemForPriceId(
  priceId: string
): Promise<{ item: BillingItem; interval: BillingInterval } | null> {
  const map = await getItemPriceMap();
  for (const [key, value] of Object.entries(map)) {
    if (value !== priceId) continue;
    const [itemPart, intervalPart] = barePriceMapKey(key).split(":");
    if (!isBillingItem(itemPart)) continue;
    if (intervalPart !== "month" && intervalPart !== "year") continue;
    return { item: itemPart, interval: intervalPart };
  }
  return null;
}

/**
 * A price from the retired per-tier catalog: which tier did it sell? Only
 * LITE / DEFAULT / PRO. Lets a subscription bought before add-ons keep
 * granting its tier until the district changes plan (which replaces its line
 * with item prices).
 */
export async function legacyPlanForPriceId(
  priceId: string
): Promise<{ plan: Plan; interval: BillingInterval } | null> {
  const map = await readMap(LEGACY_PRICE_MAP_KEY);
  for (const [key, value] of Object.entries(map)) {
    if (value !== priceId) continue;
    const [planPart, intervalPart] = barePriceMapKey(key).split(":");
    if (!(LEGACY_PLANS as readonly string[]).includes(planPart)) continue;
    if (intervalPart !== "month" && intervalPart !== "year") continue;
    return { plan: planPart as Plan, interval: intervalPart };
  }
  return null;
}

export interface CatalogEntry {
  item: BillingItem;
  interval: BillingInterval;
  unitAmount: number;
  priceId: string;
  /** "created" — a new Stripe price was minted; "reused" — the existing one still matches. */
  action: "created" | "reused";
  /** The pricing group this price belongs to, or null for the list price. */
  groupSlug: string | null;
  groupName: string | null;
}

/**
 * Create or refresh the sold item's product and prices. Safe to run repeatedly.
 *
 * An item priced at zero is skipped: a $0 recurring price would put a
 * subscription line on a district for nothing. Then every pricing group with a
 * negotiated rate gets its own price against the SAME product — a county rate
 * is a different number for the same thing, which keeps the Stripe dashboard
 * at one product however many counties sign. A group whose rate was removed,
 * or set back to list, has its price retired so its members fall back to list.
 *
 * Finally every list or group price for an item no longer sold is retired, so
 * nothing new can be bought on the add-on model while districts already
 * subscribed to it keep their lines (Stripe renews a subscription on an
 * archived price) and `itemForPriceId()` keeps reading them.
 */
export async function syncCatalog(): Promise<CatalogEntry[]> {
  const stripe = await requireStripe();
  const pricing = await getItemPricing();
  const groups = await listPricingGroups();
  const products = await readMap(PRODUCT_MAP_KEY);
  const prices = await readMap(PRICE_MAP_KEY);
  const results: CatalogEntry[] = [];

  for (const item of SOLD_ITEMS) {
    const annual = pricing[item];
    if (annual <= 0) continue;

    const productId = await ensureProduct(stripe, item, products[item]);
    products[item] = productId;

    for (const interval of INTERVALS) {
      results.push(
        await ensurePrice(stripe, prices, {
          item,
          interval,
          productId,
          unitAmount: centsForInterval(annual, interval),
          group: null,
        })
      );
    }

    if (item !== GROUP_PRICED_ITEM) continue;
    for (const group of groups) {
      const groupAnnual = groupPlanCents(group.annualCents);
      const key = (i: BillingInterval) => itemPriceMapKey(item, i, group.slug);
      if (groupAnnual == null || groupAnnual === annual) {
        for (const interval of INTERVALS) await retirePrice(stripe, prices, key(interval));
        continue;
      }
      for (const interval of INTERVALS) {
        results.push(
          await ensurePrice(stripe, prices, {
            item,
            interval,
            productId,
            unitAmount: centsForInterval(groupAnnual, interval),
            group,
          })
        );
      }
    }
  }

  // Retired items: every live (non-archived) key whose item is not sold,
  // list price or group price alike.
  for (const key of Object.keys(prices)) {
    if (key.startsWith("archived:")) continue;
    const [itemPart] = barePriceMapKey(key).split(":");
    if (isBillingItem(itemPart) && LEGACY_ITEMS.includes(itemPart)) {
      await retirePrice(stripe, prices, key);
    }
  }

  await setPlatformSetting(PRODUCT_MAP_KEY, JSON.stringify(products));
  await setPlatformSetting(PRICE_MAP_KEY, JSON.stringify(prices));
  return results;
}

/**
 * Reuse the stored price when it still matches in every respect, otherwise mint
 * a new one and archive what it replaces. The archive entry is why re-pricing
 * is safe at any time: a district stays on the price its subscription
 * references, and `itemForPriceId()` has to keep answering for it.
 */
async function ensurePrice(
  stripe: Stripe,
  prices: Record<string, string>,
  spec: {
    item: BillingItem;
    interval: BillingInterval;
    productId: string;
    unitAmount: number;
    group: PricingGroupRow | null;
  }
): Promise<CatalogEntry> {
  const { item, interval, productId, unitAmount, group } = spec;
  const key = itemPriceMapKey(item, interval, group?.slug);
  const existingId = prices[key];
  const existing = existingId ? await retrievePrice(stripe, existingId) : null;
  const common = {
    item,
    interval,
    unitAmount,
    groupSlug: group?.slug ?? null,
    groupName: group?.name ?? null,
  };

  if (
    existing &&
    existing.active &&
    existing.unit_amount === unitAmount &&
    existing.recurring?.interval === interval &&
    existing.product === productId
  ) {
    return { ...common, priceId: existing.id, action: "reused" };
  }

  const created = await stripe.prices.create({
    product: productId,
    currency: "usd",
    unit_amount: unitAmount,
    recurring: { interval },
    // The nickname is the only thing distinguishing two prices on one product
    // in the Stripe dashboard, so a co-op rate says whose it is.
    ...(group ? { nickname: group.name } : {}),
    metadata: {
      boarddrive_item: item,
      boarddrive_interval: interval,
      ...(group ? { boarddrive_pricing_group: group.slug } : {}),
    },
  });

  await retirePrice(stripe, prices, key);
  prices[key] = created.id;
  return { ...common, priceId: created.id, action: "created" };
}

/**
 * Take a price out of service without losing the ability to explain it: the id
 * moves to an `archived:` key rather than being dropped, because a district
 * still subscribed to it needs `itemForPriceId()` to resolve its line — a
 * forgotten price id is a district that pays and is silently granted nothing.
 */
async function retirePrice(
  stripe: Stripe,
  prices: Record<string, string>,
  key: string
): Promise<void> {
  const existingId = prices[key];
  if (!existingId) return;
  delete prices[key];
  prices[`archived:${Date.now()}:${key}`] = existingId;
  const existing = await retrievePrice(stripe, existingId);
  if (existing?.active) {
    await stripe.prices.update(existingId, { active: false });
  }
}

async function ensureProduct(
  stripe: Stripe,
  item: BillingItem,
  storedId: string | undefined
): Promise<string> {
  const name =
    item === "ALL"
      ? "BoardDrive"
      : item === "CORE"
        ? "BoardDrive Core"
        : `BoardDrive ${ITEM_LABELS[item]} add-on`;
  if (storedId) {
    try {
      const existing = await stripe.products.retrieve(storedId);
      if (!existing.deleted) {
        await stripe.products.update(storedId, { name, active: true });
        return storedId;
      }
    } catch {
      // Deleted in the dashboard, or the key now points at a different Stripe
      // account (test ↔ live). Fall through and create a fresh product.
    }
  }
  const created = await stripe.products.create({ name, metadata: { boarddrive_item: item } });
  return created.id;
}

async function retrievePrice(stripe: Stripe, id: string): Promise<Stripe.Price | null> {
  try {
    return await stripe.prices.retrieve(id);
  } catch {
    return null;
  }
}
