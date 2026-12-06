/**
 * Subscriptions — buying, changing, and mirroring the result back onto
 * `tenants.plan`.
 *
 * One rule holds the whole design together: **the Stripe subscription is the
 * source of truth for what a district is on**, and `syncFromSubscription()` is
 * the only place that reads it. Checkout, a plan change and a webhook all
 * converge there, so a plan can never be granted by a route optimistically
 * hoping the payment lands.
 *
 * A subscription carries one line per ITEM bought. A new one is the single
 * `ALL` line (docs/addon-pricing.md §0); a district that subscribed under the
 * add-on model may still carry Core, Public Portal and Pro lines, which keep
 * granting what they paid for. The district picks a plan; this module turns
 * that into lines and the lines back into a plan.
 *
 * Timing follows what a district would consider fair (`changeTiming` in
 * billing/plans.ts):
 *   gaining a capability, or monthly → annual — immediate, prorated.
 *   losing one, or annual → monthly — at period end, via a Stripe
 *     subscription schedule. They keep what they paid for through the period;
 *     Stripe owns the clock, so nothing here has to wake up on a date.
 *   to FREE — cancel at period end. A free tier is the absence of a
 *     subscription, not a $0 one.
 */
import type Stripe from "stripe";
import type { Plan } from "@/lib/types";
import {
  annualCentsForPlan,
  bundleForItems,
  GROUP_PRICED_ITEM,
  changeTiming,
  FREE_PLAN,
  itemsForPlan,
  monthlyCentsFromAnnual,
  planLabel,
  SOLD_ITEMS,
  SOLD_PLANS,
  type BillingInterval,
  type BillingItem,
} from "@/lib/billing/plans";
import { getTenantById } from "@/lib/tenant";
import {
  getItemPricingForGroup,
  itemForPriceId,
  legacyPlanForPriceId,
  priceIdsForPlan,
} from "./catalog";
import { pricingGroupForTenant, type PricingGroupRow } from "@/lib/billing/pricing-groups";
import {
  applyPlan,
  getBillingRecord,
  saveBillingRecord,
  tenantIdForCustomer,
  type BillingRecord,
} from "./state";
import { requireStripe } from "./stripe";

/** Stripe statuses that mean the district is entitled to the plan right now. */
const ENTITLING_STATUSES = new Set(["active", "trialing", "past_due"]);

export interface PlanQuote {
  plan: Plan;
  label: string;
  /** The sum of the plan's items. */
  annualCents: number;
  /** The sum of each item's monthly price — what Stripe will actually bill. */
  monthlyCents: number;
}

export interface BillingSummary {
  configured: boolean;
  plan: Plan;
  interval: BillingInterval | null;
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasSubscription: boolean;
  planLocked: boolean;
  pending: { plan: Plan; interval: BillingInterval | null; effectiveAt: string | null } | null;
  /**
   * The co-op or county whose negotiated rate the quotes below reflect,
   * or null when the district pays list price. Named on the page so a business
   * office can see WHY the number differs from the one on the website — an
   * unexplained lower price is a support ticket.
   */
  pricingGroup: { name: string } | null;
  /** This district's price for each item on sale, group rate applied. */
  items: Partial<Record<BillingItem, { annualCents: number; monthlyCents: number }>>;
  /** Every plan a district can choose, priced from `items`. */
  quotes: PlanQuote[];
}

/** Everything the district's billing page renders, in one call. */
export async function getBillingSummary(
  tenantId: string,
  plan: Plan,
  configured: boolean
): Promise<BillingSummary> {
  const [record, group] = await Promise.all([
    getBillingRecord(tenantId),
    pricingGroupForTenant(tenantId),
  ]);
  const pricing = await getItemPricingForGroup(group);

  const items = Object.fromEntries(
    SOLD_ITEMS.map((item) => [
      item,
      { annualCents: pricing[item], monthlyCents: monthlyCentsFromAnnual(pricing[item]) },
    ])
  ) as BillingSummary["items"];

  const quotes: PlanQuote[] = SOLD_PLANS.map((p) => ({
    plan: p,
    label: planLabel(p),
    annualCents: annualCentsForPlan(p, pricing) ?? 0,
    monthlyCents: (itemsForPlan(p) ?? []).reduce(
      (sum, item) => sum + monthlyCentsFromAnnual(pricing[item]),
      0
    ),
  }));

  return {
    configured,
    plan,
    interval: record?.interval ?? null,
    status: record?.status ?? null,
    currentPeriodEnd: record?.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: record?.cancelAtPeriodEnd ?? false,
    hasSubscription: !!record?.stripeSubscriptionId,
    planLocked: record?.planLocked ?? false,
    pending: record?.pendingPlan
      ? {
          plan: record.pendingPlan,
          interval: record.pendingInterval,
          effectiveAt: record.pendingEffectiveAt?.toISOString() ?? null,
        }
      : null,
    pricingGroup: group ? { name: group.name } : null,
    items,
    quotes,
  };
}

/**
 * The price ids for `plan`, in item order, or an error naming what is missing.
 * Shared by checkout and plan changes so both refuse the same way.
 */
async function requirePriceIds(
  plan: Plan,
  interval: BillingInterval,
  group: PricingGroupRow | null
): Promise<Record<string, string>> {
  const result = await priceIdsForPlan(plan, interval, group);
  if (!result.ok) {
    throw new Error(
      `No Stripe price for ${result.missing.join(", ")} (${interval})${
        group && result.missing.includes(GROUP_PRICED_ITEM) ? ` at the ${group.name} rate` : ""
      }. Sync the plan catalog first.`
    );
  }
  return result.priceIds;
}

/* ── Customer ────────────────────────────────────────────────────────────── */

/**
 * The district's Stripe customer, created on first use.
 *
 * Named and tagged with the tenant id so an invoice in the dashboard says
 * which district it belongs to, and so `tenantIdForCustomer()` has something
 * to resolve when a webhook arrives.
 */
async function ensureCustomer(tenantId: string, email: string | null): Promise<string> {
  const record = await getBillingRecord(tenantId);
  if (record?.stripeCustomerId) return record.stripeCustomerId;

  const stripe = await requireStripe();
  const tenant = await getTenantById(tenantId);
  const customer = await stripe.customers.create({
    name: tenant?.name ?? undefined,
    email: email ?? undefined,
    metadata: { boarddrive_tenant_id: tenantId, boarddrive_slug: tenant?.slug ?? "" },
  });
  await saveBillingRecord(tenantId, { stripeCustomerId: customer.id });
  return customer.id;
}

/* ── Buying ──────────────────────────────────────────────────────────────── */

export interface CheckoutInput {
  tenantId: string;
  plan: Plan;
  interval: BillingInterval;
  email: string | null;
  /**
   * Where Stripe sends the superuser afterwards. Built by the route from the
   * deployment's own base URL and the district's slug prefix — never from a
   * request header, which a caller could point anywhere and turn a payment
   * flow into an open redirect.
   */
  successUrl: string;
  cancelUrl: string;
}

/**
 * A hosted Checkout session for a district with no live subscription.
 *
 * Payment methods are whatever the Stripe account has enabled (card and ACH
 * both work) rather than a hard-coded list — pinning `payment_method_types`
 * here would make Checkout fail outright on an account that has not turned
 * ACH on, which is the state of a brand-new account.
 */
export async function createCheckoutSession(input: CheckoutInput): Promise<string> {
  const stripe = await requireStripe();
  const items = itemsForPlan(input.plan);
  if (!items || items.length === 0) throw new Error("Choose a paid plan.");
  const group = await pricingGroupForTenant(input.tenantId);
  const priceIds = await requirePriceIds(input.plan, input.interval, group);

  const customerId = await ensureCustomer(input.tenantId, input.email);

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    // One line per item — today the single ALL line. All on the same
    // interval, which Stripe requires of one subscription.
    line_items: items.map((item) => ({ price: priceIds[item], quantity: 1 })),
    client_reference_id: input.tenantId,
    metadata: { boarddrive_tenant_id: input.tenantId },
    subscription_data: { metadata: { boarddrive_tenant_id: input.tenantId } },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    // No coupons and no promotion-code box: there are no discounts. A
    // negotiated rate is a pricing group's price, already in priceIds.
  });

  if (!session.url) throw new Error("Stripe returned a checkout session with no URL.");
  return session.url;
}

/** The Stripe-hosted portal, for changing the card on file and pulling invoices. */
export async function createPortalSession(tenantId: string, returnUrl: string): Promise<string> {
  const stripe = await requireStripe();
  const record = await getBillingRecord(tenantId);
  if (!record?.stripeCustomerId) {
    throw new Error("This district has no Stripe customer yet.");
  }
  const session = await stripe.billingPortal.sessions.create({
    customer: record.stripeCustomerId,
    return_url: returnUrl,
  });
  return session.url;
}

/* ── Changing plan ───────────────────────────────────────────────────────── */

export interface PlanChangeResult {
  effective: "now" | "period_end";
  plan: Plan;
  interval: BillingInterval | null;
  effectiveAt: string | null;
}

/**
 * Move a subscribed district to another plan or interval.
 *
 * Only for a district that already has a subscription — the first purchase
 * goes through Checkout, because Stripe needs to collect a payment method.
 */
export async function changePlan(
  tenantId: string,
  currentPlan: Plan,
  targetPlan: Plan,
  targetInterval: BillingInterval
): Promise<PlanChangeResult> {
  const stripe = await requireStripe();
  const record = await getBillingRecord(tenantId);
  if (!record?.stripeSubscriptionId) {
    throw new Error("This district has no active subscription to change.");
  }

  const timing = changeTiming(currentPlan, record.interval, targetPlan, targetInterval);
  if (timing === "none") {
    throw new Error(`This district is already on ${planLabel(targetPlan)}, billed that way.`);
  }

  const stale = await stripe.subscriptions.retrieve(record.stripeSubscriptionId);

  // A pending change and a new decision cannot coexist — drop the old one
  // first, whichever mechanism was holding it. Then re-read: releasing a
  // schedule detaches it from the subscription, and scheduling the new change
  // against the pre-release copy would try to update a released schedule,
  // which Stripe refuses.
  await clearPendingChange(stripe, record, stale);
  const subscription = await stripe.subscriptions.retrieve(record.stripeSubscriptionId);
  const lines = subscription.items.data;
  if (lines.length === 0) throw new Error("The Stripe subscription has no items.");
  const periodEnd = lines[0].current_period_end;

  if (targetPlan === FREE_PLAN) {
    await stripe.subscriptions.update(record.stripeSubscriptionId, {
      cancel_at_period_end: true,
    });
    await saveBillingRecord(tenantId, {
      cancelAtPeriodEnd: true,
      stripeScheduleId: null,
      pendingPlan: FREE_PLAN,
      pendingInterval: null,
      pendingEffectiveAt: new Date(periodEnd * 1000),
    });
    return {
      effective: "period_end",
      plan: FREE_PLAN,
      interval: null,
      effectiveAt: new Date(periodEnd * 1000).toISOString(),
    };
  }

  // Re-resolved on every change rather than read off the subscription: a
  // district moved into a county co-op after subscribing picks up the co-op
  // rate the next time it changes plan, the only moment Stripe lets a price
  // change anyway.
  const group = await pricingGroupForTenant(tenantId);
  const priceIds = await requirePriceIds(targetPlan, targetInterval, group);
  const targetItems = itemsForPlan(targetPlan) ?? [];

  if (timing === "now") {
    const updated = await stripe.subscriptions.update(record.stripeSubscriptionId, {
      items: await lineChanges(lines, targetItems, priceIds),
      proration_behavior: "create_prorations",
      cancel_at_period_end: false,
    });
    await syncFromSubscription(updated, tenantId);
    return { effective: "now", plan: targetPlan, interval: targetInterval, effectiveAt: null };
  }

  await scheduleChange(stripe, subscription, targetItems.map((item) => priceIds[item]), targetInterval);
  const refreshed = await stripe.subscriptions.retrieve(record.stripeSubscriptionId);
  await saveBillingRecord(tenantId, {
    stripeScheduleId: scheduleIdOf(refreshed),
    cancelAtPeriodEnd: false,
    pendingPlan: targetPlan,
    pendingInterval: targetInterval,
    pendingEffectiveAt: new Date(periodEnd * 1000),
  });
  return {
    effective: "period_end",
    plan: targetPlan,
    interval: targetInterval,
    effectiveAt: new Date(periodEnd * 1000).toISOString(),
  };
}

/**
 * The `items` for an immediate subscription update: each existing line kept
 * (re-priced to the target interval or rate) when its item is still wanted,
 * deleted otherwise, and a new line for each item it does not have yet.
 *
 * A line this catalog cannot read as an item — a price from the retired
 * per-tier catalog, or one added by hand in the dashboard — is deleted: the
 * target's item lines replace it. So is a retired add-on line (CORE, PORTAL,
 * PRO) when the target is the ALL line: they are different items, and ALL
 * already grants what they did.
 */
export async function lineChanges(
  lines: readonly Stripe.SubscriptionItem[],
  targetItems: readonly BillingItem[],
  priceIds: Record<string, string>
): Promise<Stripe.SubscriptionUpdateParams.Item[]> {
  const changes: Stripe.SubscriptionUpdateParams.Item[] = [];
  const kept = new Set<BillingItem>();
  for (const line of lines) {
    const mapped = await itemForPriceId(line.price.id);
    if (mapped && targetItems.includes(mapped.item) && !kept.has(mapped.item)) {
      kept.add(mapped.item);
      changes.push({ id: line.id, price: priceIds[mapped.item], quantity: 1 });
    } else {
      changes.push({ id: line.id, deleted: true });
    }
  }
  for (const item of targetItems) {
    if (!kept.has(item)) changes.push({ price: priceIds[item], quantity: 1 });
  }
  return changes;
}

/**
 * Hold the current lines until period end, then switch to the target's.
 *
 * Stripe wants the full phase list on update, including the phase it built
 * from the subscription, so phase 0 is re-stated from the subscription's own
 * lines rather than reconstructed from our record.
 */
async function scheduleChange(
  stripe: Stripe,
  subscription: Stripe.Subscription,
  newPriceIds: readonly string[],
  newInterval: BillingInterval
): Promise<void> {
  const existingId = scheduleIdOf(subscription);
  const schedule = existingId
    ? await stripe.subscriptionSchedules.retrieve(existingId)
    : await stripe.subscriptionSchedules.create({ from_subscription: subscription.id });

  const current = schedule.phases[0];
  if (!current) throw new Error("Stripe returned a subscription schedule with no phases.");

  await stripe.subscriptionSchedules.update(schedule.id, {
    // Hand the subscription back once the new phase starts, so it renews
    // normally on the new lines instead of ending.
    end_behavior: "release",
    phases: [
      {
        items: subscription.items.data.map((line) => ({
          price: line.price.id,
          quantity: line.quantity ?? 1,
        })),
        start_date: current.start_date,
        end_date: current.end_date,
      },
      {
        items: newPriceIds.map((price) => ({ price, quantity: 1 })),
        // One cycle on the new lines, after which `end_behavior: release` hands
        // the subscription back and it renews on them by itself. A phase with
        // no duration never completes, so the schedule would stay attached
        // forever and every later change would have to fight it.
        duration: { interval: newInterval, interval_count: 1 },
        proration_behavior: "none",
      },
    ],
  });
}

/** Undo a pending downgrade or cancellation; the district stays where it is. */
export async function cancelPendingChange(tenantId: string): Promise<void> {
  const stripe = await requireStripe();
  const record = await getBillingRecord(tenantId);
  if (!record?.stripeSubscriptionId) return;
  const subscription = await stripe.subscriptions.retrieve(record.stripeSubscriptionId);
  await clearPendingChange(stripe, record, subscription);
  await saveBillingRecord(tenantId, {
    stripeScheduleId: null,
    cancelAtPeriodEnd: false,
    pendingPlan: null,
    pendingInterval: null,
    pendingEffectiveAt: null,
  });
}

async function clearPendingChange(
  stripe: Stripe,
  record: BillingRecord,
  subscription: Stripe.Subscription
): Promise<void> {
  const scheduleId = scheduleIdOf(subscription) ?? record.stripeScheduleId;
  if (scheduleId) {
    // Release, not cancel: cancelling a schedule cancels the subscription with
    // it, which would end the district's service instead of their pending change.
    await stripe.subscriptionSchedules.release(scheduleId).catch((err) => {
      console.error("[billing/subscriptions] releasing schedule failed:", err);
    });
  }
  if (subscription.cancel_at_period_end) {
    await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: false });
  }
}

function scheduleIdOf(subscription: Stripe.Subscription): string | null {
  const schedule = subscription.schedule;
  if (!schedule) return null;
  return typeof schedule === "string" ? schedule : schedule.id;
}

/* ── Stripe → us ─────────────────────────────────────────────────────────── */

/**
 * The plan a set of price ids grants, and their interval, or null.
 *
 * Every line must be read: each as an item (then `bundleForItems`, which
 * refuses a set that does not reach the Core floor), or — for a subscription
 * bought before add-ons —
 * a single line from the retired per-tier catalog, granting that tier. A line
 * neither can read makes the whole answer null: a price created by hand in the
 * dashboard, and guessing an entitlement from the lines around it would be
 * inventing one.
 */
export async function planForPriceIds(
  priceIds: readonly string[]
): Promise<{ plan: Plan; interval: BillingInterval } | null> {
  if (priceIds.length === 0) return null;
  const items: BillingItem[] = [];
  let interval: BillingInterval | null = null;
  for (const priceId of priceIds) {
    const mapped = await itemForPriceId(priceId);
    if (!mapped) {
      if (priceIds.length === 1) return legacyPlanForPriceId(priceId);
      return null;
    }
    items.push(mapped.item);
    interval ??= mapped.interval;
  }
  const plan = bundleForItems(items);
  return plan && interval ? { plan, interval } : null;
}

/**
 * Mirror a Stripe subscription onto `tenant_billing` and `tenants.plan`.
 *
 * The single point where money becomes capability. Called by the webhook for
 * every subscription event, and directly after an immediate plan change so the
 * district does not have to wait for the webhook to see what they bought.
 *
 * A subscription whose lines do not resolve to a plan (`planForPriceIds`) is
 * recorded but does NOT move the plan.
 */
export async function syncFromSubscription(
  subscription: Stripe.Subscription,
  knownTenantId?: string
): Promise<void> {
  const tenantId = knownTenantId ?? (await resolveTenantId(subscription));
  if (!tenantId) {
    console.warn(
      `[billing/subscriptions] no district for subscription ${subscription.id}; ignoring`
    );
    return;
  }

  const lines = subscription.items.data;
  const mapped = await planForPriceIds(lines.map((line) => line.price.id));
  if (!mapped && lines.length > 0) {
    console.warn(
      `[billing/subscriptions] subscription ${subscription.id} has lines that are not a plan; plan left unchanged`
    );
  }
  const periodEnd = lines[0]?.current_period_end ?? null;
  const active = ENTITLING_STATUSES.has(subscription.status);
  const canceled = subscription.status === "canceled";

  const pending = await resolvePending(subscription, periodEnd);

  await saveBillingRecord(tenantId, {
    stripeCustomerId: customerIdOf(subscription),
    // A canceled subscription is kept on the row rather than nulled: it is the
    // district's most recent billing history, and the Stripe portal still
    // needs the customer.
    stripeSubscriptionId: subscription.id,
    stripeScheduleId: scheduleIdOf(subscription),
    interval: mapped?.interval ?? intervalOf(lines[0]),
    status: subscription.status,
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    pendingPlan: pending?.plan ?? null,
    pendingInterval: pending?.interval ?? null,
    pendingEffectiveAt: pending?.effectiveAt ?? null,
  });

  if (canceled) {
    // The subscription is over and nothing replaced it — back to the free tier.
    await applyPlan(tenantId, FREE_PLAN);
    return;
  }
  if (active && mapped) {
    await applyPlan(tenantId, mapped.plan);
  }
}

/** What the subscription switches to at period end, if anything. */
async function resolvePending(
  subscription: Stripe.Subscription,
  periodEnd: number | null
): Promise<{ plan: Plan; interval: BillingInterval | null; effectiveAt: Date | null } | null> {
  if (subscription.cancel_at_period_end) {
    return {
      plan: FREE_PLAN,
      interval: null,
      effectiveAt: periodEnd ? new Date(periodEnd * 1000) : null,
    };
  }
  const scheduleId = scheduleIdOf(subscription);
  if (!scheduleId) return null;

  const stripe = await requireStripe();
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId).catch(() => null);
  const nextPhase = schedule?.phases?.[1];
  const priceIds = (nextPhase?.items ?? [])
    .map((phaseItem) => (typeof phaseItem.price === "string" ? phaseItem.price : phaseItem.price?.id))
    .filter((id): id is string => !!id);

  const mapped = await planForPriceIds(priceIds);
  if (!mapped) return null;
  return {
    plan: mapped.plan,
    interval: mapped.interval,
    effectiveAt: nextPhase?.start_date ? new Date(nextPhase.start_date * 1000) : null,
  };
}

function intervalOf(item: Stripe.SubscriptionItem | undefined): BillingInterval | null {
  // Stripe types this as an open union — it also has `day` and `week`, which
  // we never create. Anything we don't sell reads as "no interval" rather than
  // being coerced into one of ours.
  const interval: string | undefined = item?.price?.recurring?.interval;
  return interval === "month" || interval === "year" ? interval : null;
}

function customerIdOf(subscription: Stripe.Subscription): string {
  return typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer.id;
}

/**
 * Which district does this subscription belong to?
 *
 * The metadata we stamp at Checkout is checked first because it survives a
 * customer being recreated; the customer lookup is the fallback for a
 * subscription started from the Stripe dashboard.
 */
async function resolveTenantId(subscription: Stripe.Subscription): Promise<string | null> {
  const fromMetadata = subscription.metadata?.boarddrive_tenant_id;
  if (fromMetadata) return fromMetadata;
  return tenantIdForCustomer(customerIdOf(subscription));
}

/** Re-read a subscription from Stripe and mirror it. Used to reconcile by hand. */
export async function refreshSubscription(tenantId: string): Promise<boolean> {
  const record = await getBillingRecord(tenantId);
  if (!record?.stripeSubscriptionId) return false;
  const stripe = await requireStripe();
  const subscription = await stripe.subscriptions.retrieve(record.stripeSubscriptionId);
  await syncFromSubscription(subscription, tenantId);
  return true;
}
