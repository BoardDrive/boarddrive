/**
 * Plan pricing — the arithmetic behind every price this product quotes.
 *
 * Deliberately free of Stripe, the database, and `next/server`: it is imported
 * by the district's billing page, the platform admin's catalog page, the
 * Checkout builder and the catalog sync, so all four quote the same number.
 * Stripe is the system of record for what was *charged*; this module is the
 * system of record for what we *ask*.
 *
 * What is sold is ONE plan with everything in it (docs/addon-pricing.md §0):
 * the `ALL` item, one Stripe product, recorded on `tenants.plan` as
 * `CORE_PORTAL_PRO` — the bundle value that already clears every capability
 * floor, so no enum value and no gate had to change.
 *
 * The add-on items — CORE, PORTAL, PRO — are no longer sold but are still
 * READ: a district that subscribed under the add-on model keeps lines priced
 * in them, and the webhook must keep granting what those lines paid for.
 * Items therefore stand for capabilities (`ITEM_CAPABILITIES`), and every rule
 * below compares capabilities, not item names.
 *
 * Two rules live here and nowhere else:
 *
 *   1. An item has ONE list price — the annual one. The monthly price is
 *      derived (`monthlyCentsFromAnnual`), never stored separately, so the two
 *      cannot drift.
 *   2. Monthly is the annual price ÷ 12 rounded **up to a whole dollar**
 *      ($1,000/yr → $84/mo, not $83.33). Paying monthly therefore costs
 *      slightly more over a year, which is intended.
 *
 * A pricing group (a county co-op, a regional agency) negotiates the plan's
 * price: `applyGroupPricing` replaces ALL's annual number for its members.
 * There are no discounts or coupons; a negotiated group rate is the only way to
 * pay less than list.
 */
import { planLabels, legacyPlanLabels } from "@/lib/config";
import type { Plan } from "@/lib/types";

export type BillingInterval = "month" | "year";

/* ── Items ───────────────────────────────────────────────────────────────── */

/**
 * A line a subscription can carry. `ALL` is the one plan on sale; CORE, PORTAL
 * and PRO are the retired base plan and add-ons, kept so subscriptions bought
 * on them still resolve.
 */
export type BillingItem = "ALL" | "CORE" | "PORTAL" | "PRO";

/** A capability floor an item clears — `MinPlan` in features.ts. */
export type BillingCapability = "CORE" | "PORTAL" | "PRO";

/** Every item this build can read off a subscription. */
export const BILLING_ITEMS: readonly BillingItem[] = ["ALL", "CORE", "PORTAL", "PRO"];

/**
 * The items on sale: priced on `/platform/billing`, minted by the catalog
 * sync, quoted to districts. Anything else in `BILLING_ITEMS` is legacy.
 */
export const SOLD_ITEMS: readonly BillingItem[] = ["ALL"];

/** Items no longer sold. The catalog sync retires their list and group prices. */
export const LEGACY_ITEMS: readonly BillingItem[] = BILLING_ITEMS.filter(
  (item) => !SOLD_ITEMS.includes(item)
);

/** The item a pricing group negotiates. */
export const GROUP_PRICED_ITEM: BillingItem = "ALL";

export const ITEM_LABELS: Record<BillingItem, string> = {
  ALL: "BoardDrive",
  CORE: "Core",
  PORTAL: "Public Portal",
  PRO: "Pro",
};

/** What each item grants. ALL is the whole product. */
const ITEM_CAPABILITIES: Record<BillingItem, readonly BillingCapability[]> = {
  ALL: ["CORE", "PORTAL", "PRO"],
  CORE: ["CORE"],
  PORTAL: ["PORTAL"],
  PRO: ["PRO"],
};

/** The capabilities a set of items grants, deduplicated. */
export function capabilitiesForItems(items: Iterable<BillingItem>): Set<BillingCapability> {
  const out = new Set<BillingCapability>();
  for (const item of items) for (const cap of ITEM_CAPABILITIES[item]) out.add(cap);
  return out;
}

export function isBillingItem(value: unknown): value is BillingItem {
  return typeof value === "string" && (BILLING_ITEMS as readonly string[]).includes(value);
}

/**
 * List price per item per year, in cents — the sales site's numbers. These are
 * DEFAULTS: a platform admin can override the sold item's from
 * `/platform/billing` (the `stripeItemPricing` platform setting, read through
 * `resolveItemPricing()`).
 *
 * The legacy items keep their old list prices for reference only: nothing
 * quotes, mints or charges them any more. A subscriber on one pays the price
 * on their Stripe line, not this number.
 */
export const DEFAULT_ITEM_ANNUAL_CENTS: Record<BillingItem, number> = {
  ALL: 400_000,
  CORE: 240_000,
  PORTAL: 120_000,
  PRO: 120_000,
};

/* ── Plans and bundles ───────────────────────────────────────────────────── */

/**
 * The choices a district can make on its billing page, cheapest first: no
 * subscription, or the one paid plan.
 *
 * `planLabels` in `src/lib/config.ts` is the designated list of "plans the
 * product actually sells"; this adds order. `plans.test.ts` asserts the two
 * agree.
 */
export const SOLD_PLANS: readonly Plan[] = ["FREE", "CORE_PORTAL_PRO"];

/** The paid plan — what a district subscribes to. */
export const PAID_PLAN: Plan = "CORE_PORTAL_PRO";

/**
 * The tier a district sits on with no subscription at all.
 *
 * Free is the *absence* of a subscription, not a $0 one — a $0 subscription
 * would still need a payment method on file to survive Stripe's dunning rules.
 * Cancelling lands here; subscribing leaves here.
 */
export const FREE_PLAN: Plan = "FREE";

/**
 * The items each plan is bought as today. The paid plan is the single ALL
 * line; the retired bundles and the old ladder keep their add-on items so a
 * district still on one can be compared with the paid plan when it changes;
 * ENTERPRISE has no item set (it was never sold through this).
 */
const PLAN_ITEMS: Partial<Record<Plan, readonly BillingItem[]>> = {
  FREE: [],
  CORE_PORTAL_PRO: ["ALL"],
  CORE: ["CORE"],
  CORE_PORTAL: ["CORE", "PORTAL"],
  CORE_PRO: ["CORE", "PRO"],
  LITE: ["CORE"],
  DEFAULT: ["CORE", "PORTAL"],
  PRO: ["ALL"],
};

const ALL_PLANS: readonly Plan[] = [
  "FREE", "LITE", "DEFAULT", "PRO", "ENTERPRISE", "CORE", "CORE_PORTAL", "CORE_PRO", "CORE_PORTAL_PRO",
];

export function isPlan(value: unknown): value is Plan {
  return typeof value === "string" && (ALL_PLANS as readonly string[]).includes(value);
}

export function isBillingInterval(value: unknown): value is BillingInterval {
  return value === "month" || value === "year";
}

/** Can a district superuser move themselves onto this plan without talking to us? */
export function isSelfServePlan(plan: Plan): boolean {
  return SOLD_PLANS.includes(plan);
}

/** The items a plan stands for, or null for one with none (ENTERPRISE, unknown). */
export function itemsForPlan(plan: string | null | undefined): readonly BillingItem[] | null {
  return (plan && PLAN_ITEMS[plan as Plan]) || null;
}

/**
 * The bundle a set of items grants. Read through capabilities, so the single
 * ALL line and the retired three-line Core + Portal + Pro both grant
 * `CORE_PORTAL_PRO`. Null for any set that does not reach the Core floor,
 * including the empty set: an add-on alone was never sold, and the webhook
 * must grant nothing rather than infer a Core subscription from one.
 */
export function bundleForItems(items: Iterable<BillingItem>): Plan | null {
  const set = capabilitiesForItems(items);
  if (!set.has("CORE")) return null;
  if (set.has("PORTAL") && set.has("PRO")) return "CORE_PORTAL_PRO";
  if (set.has("PORTAL")) return "CORE_PORTAL";
  if (set.has("PRO")) return "CORE_PRO";
  return "CORE";
}

/** A plan's annual price: the sum of its items. 0 for FREE, null for a plan with no items. */
export function annualCentsForPlan(
  plan: Plan,
  itemPricing: Record<BillingItem, number>
): number | null {
  const items = itemsForPlan(plan);
  if (!items) return null;
  return items.reduce((sum, item) => sum + itemPricing[item], 0);
}

/**
 * When a change from one plan to another takes effect. Compared by
 * capability, not item: a district on the retired Core + Pro moving to the
 * paid plan gains the Portal and loses nothing, even though its CORE and PRO
 * lines are replaced by one ALL line.
 *
 *   now        — the district gains something today and loses nothing, or
 *                moves monthly → annual on the same capabilities. Stripe
 *                prorates.
 *   period_end — anything that removes a capability, cancels, or moves
 *                annual → monthly. They paid through the period; they keep it.
 *   none       — the same capabilities on the same interval: nothing to do.
 *
 * A change that both adds and removes (the retired Core + Portal → Core + Pro)
 * waits for period end as a whole: splitting it would bill the new capability
 * now while the dropped one is still paid for.
 */
export function changeTiming(
  currentPlan: Plan,
  currentInterval: BillingInterval | null,
  targetPlan: Plan,
  targetInterval: BillingInterval
): "now" | "period_end" | "none" {
  const current = capabilitiesForItems(itemsForPlan(currentPlan) ?? []);
  const target = capabilitiesForItems(itemsForPlan(targetPlan) ?? []);
  const removes = [...current].some((cap) => !target.has(cap));
  const adds = [...target].some((cap) => !current.has(cap));
  if (target.size === 0) return current.size === 0 ? "none" : "period_end";
  if (removes) return "period_end";
  if (currentInterval === "year" && targetInterval === "month") return "period_end";
  if (adds) return "now";
  if (currentInterval === "month" && targetInterval === "year") return "now";
  return "none";
}

/**
 * Display name for a plan.
 *
 * Falls back through the retired ladder's names to the raw enum value: a
 * district still on DEFAULT reads "Default" until it is remapped, and a value
 * a branch added before this build knows it renders as itself rather than
 * "undefined" — the same reason `unknownBadge` exists in config.ts.
 */
export function planLabel(plan: string): string {
  return planLabels[plan] ?? legacyPlanLabels[plan] ?? plan;
}

/**
 * Monthly price in cents: annual ÷ 12, rounded UP to the next whole dollar.
 *
 *   $1,000/yr → 83.33 → $84/mo
 *   $2,000/yr → 166.67 → $167/mo
 *   $3,000/yr → 250.00 → $250/mo
 */
export function monthlyCentsFromAnnual(annualCents: number): number {
  if (annualCents <= 0) return 0;
  return Math.ceil(annualCents / 12 / 100) * 100;
}

export function centsForInterval(annualCents: number, interval: BillingInterval): number {
  return interval === "year" ? annualCents : monthlyCentsFromAnnual(annualCents);
}

/* ── Pricing ─────────────────────────────────────────────────────────────── */

/**
 * Merge the `stripeItemPricing` platform setting over the item list prices.
 *
 * Anything unparseable, negative, not a whole number of cents, or keyed by
 * something other than an item is ignored in favour of the default rather than
 * throwing: a corrupt settings row must not take the billing page down, and
 * quoting the documented list price is the safe failure.
 *
 * A separate setting from the old per-tier `stripePlanPricing` on purpose: that
 * one is keyed by LITE / DEFAULT / PRO, and reading its "PRO" (a whole tier's
 * price) as the Pro add-on's would quote a district several thousand dollars
 * for an add-on.
 */
export function resolveItemPricing(raw: string | null | undefined): Record<BillingItem, number> {
  const pricing = { ...DEFAULT_ITEM_ANNUAL_CENTS };
  if (!raw) return pricing;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return pricing;
  }
  if (!parsed || typeof parsed !== "object") return pricing;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isBillingItem(key)) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) continue;
    pricing[key] = value;
  }
  return pricing;
}

/**
 * The negotiated plan rate in a pricing group's stored map, or null when it
 * has none. `pricing_groups.annual_cents` is jsonb, so `unknown` is the honest
 * type; anything but a positive whole number under `ALL` is ignored.
 *
 * That deliberately includes a `CORE` key: under the add-on model a group
 * negotiated the $2,400 Core price, and reading that number as the price of
 * the whole plan would sell everything at the old Core rate. Such a group
 * quotes list until a platform admin sets its new rate.
 */
export function groupPlanCents(overrides: unknown): number | null {
  if (!overrides || typeof overrides !== "object") return null;
  const value = (overrides as Record<string, unknown>)[GROUP_PRICED_ITEM];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** Layer a pricing group's negotiated rate over the item list prices. */
export function applyGroupPricing(
  base: Record<BillingItem, number>,
  overrides: unknown
): Record<BillingItem, number> {
  const rate = groupPlanCents(overrides);
  return rate == null ? { ...base } : { ...base, [GROUP_PRICED_ITEM]: rate };
}

/**
 * Validate a pricing group's `{ ALL: annualCents }` map before it is stored.
 * Returns an error message, or null when it is well-formed.
 *
 * Only the plan's price is accepted. Zero is rejected rather than treated as
 * free: a co-op rate of $0 is a district that should be on FREE, and minting a
 * $0 recurring price would put a subscription on someone who should not have
 * one.
 */
export function validateGroupPricing(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw !== "object") return "Expected a pricing object.";
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key !== GROUP_PRICED_ITEM) {
      return `${key} cannot be priced for a group. Groups negotiate the price of the plan only.`;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      return "The group price must be a whole number of cents, greater than zero.";
    }
  }
  return null;
}

/**
 * A pricing-group slug is a SEGMENT of the Stripe price-map key, which is
 * colon-delimited — so a slug containing a colon would make `itemForPriceId()`
 * resolve the wrong item, and the webhook would grant a district something
 * other than what they bought. Lowercase alphanumerics and hyphens only, and
 * it may not start with a hyphen.
 */
export function isPricingGroupSlug(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
}

/**
 * `"ALL:year"`, or `"group:marion-county:ALL:year"` — the key shape used by
 * the stored Stripe item price map.
 *
 * The group is a PREFIX rather than a suffix so `itemForPriceId()` can strip
 * it the same way it strips `archived:`, leaving `ITEM:interval` to split on.
 * A suffix would land inside the interval segment and stop the webhook
 * resolving an item at all.
 */
export function itemPriceMapKey(
  item: BillingItem,
  interval: BillingInterval,
  groupSlug?: string | null
): string {
  const base = `${item}:${interval}`;
  return groupSlug ? `group:${groupSlug}:${base}` : base;
}

/** Strip the `archived:<ts>:` and `group:<slug>:` prefixes back to `KEY:interval`. */
export function barePriceMapKey(key: string): string {
  return key.replace(/^archived:\d+:/, "").replace(/^group:[^:]+:/, "");
}

/** US dollars, no cents when the amount is whole. `12345` → `"$123.45"`. */
export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}
