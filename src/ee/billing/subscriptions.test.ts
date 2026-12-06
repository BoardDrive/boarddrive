import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Subscriptions on items: what Checkout is asked for, how a change edits the
 * lines, and which plan a subscription's lines grant. Stripe, the platform
 * settings and the billing record are mocked; the price maps below are what
 * `syncCatalog` would have written — the one sold item (ALL), plus the retired
 * add-on items a district may still be subscribed to.
 */

const ITEM_MAP: Record<string, string> = {
  "ALL:year": "price_all_y",
  "ALL:month": "price_all_m",
  "group:marion:ALL:year": "price_all_marion_y",
  "CORE:year": "price_core_y",
  "CORE:month": "price_core_m",
  "PORTAL:year": "price_portal_y",
  "PORTAL:month": "price_portal_m",
  "PRO:year": "price_pro_y",
  "PRO:month": "price_pro_m",
  "group:marion:CORE:year": "price_core_marion_y",
  "archived:1700000000000:CORE:year": "price_core_old_y",
};
const LEGACY_MAP: Record<string, string> = { "DEFAULT:year": "price_default_y" };
const settings: Record<string, string | null> = {
  stripeItemPriceMap: JSON.stringify(ITEM_MAP),
  stripePriceMap: JSON.stringify(LEGACY_MAP),
  stripeItemPricing: null,
};
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (key: string) => settings[key] ?? null,
  setPlatformSetting: async () => {},
}));

let group: { name: string; slug: string; annualCents: unknown } | null = null;
vi.mock("@/lib/billing/pricing-groups", () => ({
  pricingGroupForTenant: async () => group,
  listPricingGroups: async () => [],
}));
vi.mock("@/lib/tenant", () => ({ getTenantById: async () => ({ name: "D", slug: "d" }) }));

const applyPlan = vi.fn(async () => true);
const saveBillingRecord = vi.fn(async () => ({}));
let record: Record<string, unknown> | null = null;
vi.mock("./state", () => ({
  applyPlan: (...a: unknown[]) => applyPlan(...(a as [])),
  getBillingRecord: async () => record,
  saveBillingRecord: (...a: unknown[]) => saveBillingRecord(...(a as [])),
  tenantIdForCustomer: async () => "t1",
}));

const checkoutCreate = vi.fn(async (_params: unknown) => ({ url: "https://checkout" }));
const subscriptionsUpdate = vi.fn(async (_id: string, _params: unknown) => subscription([]));
const scheduleUpdate = vi.fn(async () => ({}));
let current: ReturnType<typeof subscription> = subscription([]);
const stripe = {
  checkout: { sessions: { create: checkoutCreate } },
  customers: { create: async () => ({ id: "cus_1" }) },
  subscriptions: {
    retrieve: async () => current,
    update: subscriptionsUpdate,
  },
  subscriptionSchedules: {
    create: async () => ({ id: "sch_1", phases: [{ start_date: 1, end_date: 2 }] }),
    retrieve: async () => ({ id: "sch_1", phases: [{ start_date: 1, end_date: 2 }] }),
    update: scheduleUpdate,
    release: async () => ({}),
  },
};
vi.mock("./stripe", () => ({ requireStripe: async () => stripe }));

function subscription(priceIds: string[], extra: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    metadata: { boarddrive_tenant_id: "t1" },
    cancel_at_period_end: false,
    schedule: null,
    items: {
      data: priceIds.map((id, i) => ({
        id: `si_${i}`,
        price: { id, recurring: { interval: id.endsWith("_m") ? "month" : "year" } },
        quantity: 1,
        current_period_end: 1_900_000_000,
      })),
    },
    ...extra,
  } as never;
}

const { changePlan, createCheckoutSession, lineChanges, planForPriceIds, syncFromSubscription } =
  await import("./subscriptions");

beforeEach(() => {
  vi.clearAllMocks();
  group = null;
  record = { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", interval: "year" };
});

describe("planForPriceIds", () => {
  it("reads the one ALL line as the paid plan, list or group price", async () => {
    expect(await planForPriceIds(["price_all_y"])).toEqual({ plan: "CORE_PORTAL_PRO", interval: "year" });
    expect(await planForPriceIds(["price_all_m"])).toEqual({ plan: "CORE_PORTAL_PRO", interval: "month" });
    expect((await planForPriceIds(["price_all_marion_y"]))?.plan).toBe("CORE_PORTAL_PRO");
  });

  it("still reads a set of retired add-on lines as their bundle", async () => {
    expect(await planForPriceIds(["price_core_y"])).toEqual({ plan: "CORE", interval: "year" });
    expect(await planForPriceIds(["price_pro_m", "price_core_m"])).toEqual({
      plan: "CORE_PRO",
      interval: "month",
    });
    expect(await planForPriceIds(["price_core_y", "price_portal_y", "price_pro_y"])).toEqual({
      plan: "CORE_PORTAL_PRO",
      interval: "year",
    });
  });

  it("reads a group's and an archived Core price as Core", async () => {
    expect((await planForPriceIds(["price_core_marion_y"]))?.plan).toBe("CORE");
    expect((await planForPriceIds(["price_core_old_y", "price_portal_y"]))?.plan).toBe("CORE_PORTAL");
  });

  it("grants nothing for add-ons without Core", async () => {
    expect(await planForPriceIds(["price_pro_y"])).toBeNull();
    expect(await planForPriceIds(["price_portal_y", "price_pro_y"])).toBeNull();
  });

  it("grants nothing when any line is unknown", async () => {
    expect(await planForPriceIds(["price_core_y", "price_hand_made"])).toBeNull();
    expect(await planForPriceIds([])).toBeNull();
  });

  it("still resolves a single line bought on the retired ladder", async () => {
    expect(await planForPriceIds(["price_default_y"])).toEqual({ plan: "DEFAULT", interval: "year" });
  });
});

describe("syncFromSubscription", () => {
  it("grants the paid plan for the ALL line", async () => {
    await syncFromSubscription(subscription(["price_all_y"]), "t1");
    expect(applyPlan).toHaveBeenCalledWith("t1", "CORE_PORTAL_PRO");
  });

  it("keeps granting a retired add-on subscription what it paid for", async () => {
    await syncFromSubscription(subscription(["price_core_y", "price_pro_y"]), "t1");
    expect(applyPlan).toHaveBeenCalledWith("t1", "CORE_PRO");
  });

  it("does not move the plan for lines it cannot read", async () => {
    await syncFromSubscription(subscription(["price_pro_y"]), "t1");
    expect(applyPlan).not.toHaveBeenCalled();
    expect(saveBillingRecord).toHaveBeenCalled();
  });

  it("returns a canceled district to Free", async () => {
    await syncFromSubscription(subscription(["price_core_y"], { status: "canceled" }), "t1");
    expect(applyPlan).toHaveBeenCalledWith("t1", "FREE");
  });
});

describe("createCheckoutSession", () => {
  const input = {
    tenantId: "t1",
    email: "a@b.c",
    successUrl: "https://ok",
    cancelUrl: "https://no",
  };

  it("asks for the one ALL line, with no coupon or code box", async () => {
    await createCheckoutSession({ ...input, plan: "CORE_PORTAL_PRO", interval: "year" });
    const params = checkoutCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(params.line_items).toEqual([{ price: "price_all_y", quantity: 1 }]);
    expect(params).not.toHaveProperty("discounts");
    expect(params).not.toHaveProperty("allow_promotion_codes");
  });

  it("uses the group's price for the plan", async () => {
    group = { name: "Marion", slug: "marion", annualCents: { ALL: 350_000 } };
    await createCheckoutSession({ ...input, plan: "CORE_PORTAL_PRO", interval: "year" });
    const params = checkoutCreate.mock.calls[0][0] as { line_items: unknown };
    expect(params.line_items).toEqual([{ price: "price_all_marion_y", quantity: 1 }]);
  });

  it("refuses rather than billing list price when a group's price is missing", async () => {
    group = { name: "Marion", slug: "marion", annualCents: { ALL: 350_000 } };
    await expect(
      createCheckoutSession({ ...input, plan: "CORE_PORTAL_PRO", interval: "month" })
    ).rejects.toThrow(/Sync the plan catalog/);
    expect(checkoutCreate).not.toHaveBeenCalled();
  });

  it("quotes list for a group whose only rate is an old Core price", async () => {
    // A $2,000 Core rate is not a price for the whole plan.
    group = { name: "Marion", slug: "marion", annualCents: { CORE: 200_000 } };
    await createCheckoutSession({ ...input, plan: "CORE_PORTAL_PRO", interval: "year" });
    const params = checkoutCreate.mock.calls[0][0] as { line_items: unknown };
    expect(params.line_items).toEqual([{ price: "price_all_y", quantity: 1 }]);
  });

  it("refuses Free — there is nothing to check out", async () => {
    await expect(createCheckoutSession({ ...input, plan: "FREE", interval: "year" })).rejects.toThrow();
  });
});

describe("lineChanges", () => {
  const lines = (ids: string[]) =>
    ids.map((id, i) => ({ id: `si_${i}`, price: { id } })) as never;

  it("keeps existing lines, adds the new item", async () => {
    const changes = await lineChanges(lines(["price_core_y"]), ["CORE", "PRO"], {
      CORE: "price_core_y",
      PRO: "price_pro_y",
    });
    expect(changes).toEqual([
      { id: "si_0", price: "price_core_y", quantity: 1 },
      { price: "price_pro_y", quantity: 1 },
    ]);
  });

  it("re-prices every kept line on an interval change", async () => {
    const changes = await lineChanges(lines(["price_core_m", "price_pro_m"]), ["CORE", "PRO"], {
      CORE: "price_core_y",
      PRO: "price_pro_y",
    });
    expect(changes).toEqual([
      { id: "si_0", price: "price_core_y", quantity: 1 },
      { id: "si_1", price: "price_pro_y", quantity: 1 },
    ]);
  });

  it("replaces retired add-on lines with the one ALL line", async () => {
    const changes = await lineChanges(lines(["price_core_y", "price_pro_y"]), ["ALL"], {
      ALL: "price_all_y",
    });
    expect(changes).toEqual([
      { id: "si_0", deleted: true },
      { id: "si_1", deleted: true },
      { price: "price_all_y", quantity: 1 },
    ]);
  });

  it("replaces a retired-ladder line with item lines", async () => {
    const changes = await lineChanges(lines(["price_default_y"]), ["CORE", "PORTAL", "PRO"], {
      CORE: "price_core_y",
      PORTAL: "price_portal_y",
      PRO: "price_pro_y",
    });
    expect(changes).toEqual([
      { id: "si_0", deleted: true },
      { price: "price_core_y", quantity: 1 },
      { price: "price_portal_y", quantity: 1 },
      { price: "price_pro_y", quantity: 1 },
    ]);
  });
});

describe("changePlan", () => {
  it("moves a retired add-on subscription onto the plan now, prorated", async () => {
    current = subscription(["price_core_y", "price_pro_y"]);
    subscriptionsUpdate.mockResolvedValueOnce(subscription(["price_all_y"]));
    const result = await changePlan("t1", "CORE_PRO", "CORE_PORTAL_PRO", "year");
    expect(result.effective).toBe("now");
    const params = subscriptionsUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(params.items).toEqual([
      { id: "si_0", deleted: true },
      { id: "si_1", deleted: true },
      { price: "price_all_y", quantity: 1 },
    ]);
    expect(params.proration_behavior).toBe("create_prorations");
    expect(params).not.toHaveProperty("discounts");
    expect(applyPlan).toHaveBeenCalledWith("t1", "CORE_PORTAL_PRO");
  });

  it("re-prices monthly → annual now", async () => {
    record = { ...record, interval: "month" };
    current = subscription(["price_all_m"]);
    subscriptionsUpdate.mockResolvedValueOnce(subscription(["price_all_y"]));
    const result = await changePlan("t1", "CORE_PORTAL_PRO", "CORE_PORTAL_PRO", "year");
    expect(result.effective).toBe("now");
    const params = subscriptionsUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(params.items).toEqual([{ id: "si_0", price: "price_all_y", quantity: 1 }]);
  });

  it("schedules annual → monthly for period end and grants nothing now", async () => {
    current = subscription(["price_all_y"]);
    const result = await changePlan("t1", "CORE_PORTAL_PRO", "CORE_PORTAL_PRO", "month");
    expect(result.effective).toBe("period_end");
    expect(subscriptionsUpdate).not.toHaveBeenCalled();
    const phases = (scheduleUpdate.mock.calls[0] as unknown as [string, { phases: { items: unknown[] }[] }])[1].phases;
    expect(phases[0].items).toEqual([{ price: "price_all_y", quantity: 1 }]);
    expect(phases[1].items).toEqual([{ price: "price_all_m", quantity: 1 }]);
    expect(applyPlan).not.toHaveBeenCalled();
    expect(saveBillingRecord).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ pendingPlan: "CORE_PORTAL_PRO", pendingInterval: "month" })
    );
  });

  it("refuses a change to what the district already has", async () => {
    current = subscription(["price_all_y"]);
    await expect(changePlan("t1", "CORE_PORTAL_PRO", "CORE_PORTAL_PRO", "year")).rejects.toThrow(
      /already on/
    );
  });
});
