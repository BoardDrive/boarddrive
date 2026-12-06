import { describe, expect, it } from "vitest";
import {
  annualCentsForPlan,
  applyGroupPricing,
  barePriceMapKey,
  BILLING_ITEMS,
  bundleForItems,
  centsForInterval,
  changeTiming,
  DEFAULT_ITEM_ANNUAL_CENTS,
  formatUsd,
  FREE_PLAN,
  groupPlanCents,
  isPricingGroupSlug,
  isSelfServePlan,
  itemPriceMapKey,
  itemsForPlan,
  monthlyCentsFromAnnual,
  resolveItemPricing,
  SOLD_ITEMS,
  SOLD_PLANS,
  validateGroupPricing,
  type BillingInterval,
} from "./plans";
import { planLabels } from "@/lib/config";
import { type Plan } from "@/lib/types";

/**
 * The monthly rounding rule is the one piece of pricing arithmetic a district
 * can check against their invoice, so it is pinned exactly.
 */
describe("monthlyCentsFromAnnual", () => {
  it("prices the plan as on the sales site: $4,000/yr, $334/mo", () => {
    expect(DEFAULT_ITEM_ANNUAL_CENTS.ALL).toBe(400_000);
    expect(monthlyCentsFromAnnual(400_000)).toBe(33_400);
  });

  it("never rounds down, even one cent over a whole-dollar monthly", () => {
    expect(monthlyCentsFromAnnual(100_000)).toBe(8_400);
    expect(monthlyCentsFromAnnual(120_001)).toBe(10_100);
  });

  it("treats a free plan as free on both intervals", () => {
    expect(centsForInterval(0, "year")).toBe(0);
    expect(centsForInterval(0, "month")).toBe(0);
  });

  it("returns the annual price untouched on the year interval", () => {
    expect(centsForInterval(240_000, "year")).toBe(240_000);
  });
});

describe("items and bundles", () => {
  it("sells the paid plan as the one ALL line", () => {
    expect(SOLD_ITEMS).toEqual(["ALL"]);
    expect(itemsForPlan("CORE_PORTAL_PRO")).toEqual(["ALL"]);
    expect(bundleForItems(["ALL"])).toBe("CORE_PORTAL_PRO");
  });

  it("maps every retired bundle to its items and back", () => {
    for (const plan of ["CORE", "CORE_PORTAL", "CORE_PRO"] as const) {
      const items = itemsForPlan(plan)!;
      expect(items[0], plan).toBe("CORE");
      expect(bundleForItems(items), plan).toBe(plan);
    }
  });

  it("reads the retired three-line Core + Portal + Pro as the paid plan", () => {
    expect(bundleForItems(["CORE", "PORTAL", "PRO"])).toBe("CORE_PORTAL_PRO");
  });

  it("treats the order of items as irrelevant", () => {
    expect(bundleForItems(["PRO", "CORE", "PORTAL"])).toBe("CORE_PORTAL_PRO");
    expect(bundleForItems(["PRO", "CORE"])).toBe("CORE_PRO");
  });

  it("grants nothing for a set without Core — an add-on alone is not sold", () => {
    expect(bundleForItems([])).toBeNull();
    expect(bundleForItems(["PORTAL"])).toBeNull();
    expect(bundleForItems(["PORTAL", "PRO"])).toBeNull();
  });

  it("reads the retired ladder as its plan's items", () => {
    expect(itemsForPlan("LITE")).toEqual(itemsForPlan("CORE"));
    expect(itemsForPlan("DEFAULT")).toEqual(itemsForPlan("CORE_PORTAL"));
    expect(itemsForPlan("PRO")).toEqual(itemsForPlan("CORE_PORTAL_PRO"));
  });

  it("gives ENTERPRISE and unknown plans no items", () => {
    expect(itemsForPlan("ENTERPRISE")).toBeNull();
    expect(itemsForPlan("NONSENSE")).toBeNull();
    expect(itemsForPlan(FREE_PLAN)).toEqual([]);
  });

  it("prices a plan as the sum of its items", () => {
    const list = DEFAULT_ITEM_ANNUAL_CENTS;
    expect(annualCentsForPlan("FREE", list)).toBe(0);
    expect(annualCentsForPlan("CORE_PORTAL_PRO", list)).toBe(400_000);
    expect(annualCentsForPlan("ENTERPRISE", list)).toBeNull();
  });
});

describe("changeTiming", () => {
  const t = (from: Plan, fromI: BillingInterval | null, to: Plan, toI: BillingInterval) =>
    changeTiming(from, fromI, to, toI);

  it("moves any retired bundle onto the paid plan now — it only gains", () => {
    // Compared by capability: their Core and Pro lines are replaced by ALL,
    // but nothing they had is taken away.
    expect(t("CORE", "year", "CORE_PORTAL_PRO", "year")).toBe("now");
    expect(t("CORE_PORTAL", "month", "CORE_PORTAL_PRO", "month")).toBe("now");
    expect(t("CORE_PRO", "year", "CORE_PORTAL_PRO", "year")).toBe("now");
    expect(t("LITE", "year", "CORE_PORTAL_PRO", "year")).toBe("now");
  });

  it("treats the paid plan's interval change like any other", () => {
    expect(t("CORE_PORTAL_PRO", "month", "CORE_PORTAL_PRO", "year")).toBe("now");
    expect(t("CORE_PORTAL_PRO", "year", "CORE_PORTAL_PRO", "month")).toBe("period_end");
    expect(t("CORE_PORTAL_PRO", "year", "CORE_PORTAL_PRO", "year")).toBe("none");
    // The old ladder's PRO had everything too.
    expect(t("PRO", "year", "CORE_PORTAL_PRO", "year")).toBe("none");
  });

  it("applies an added add-on now", () => {
    expect(t("CORE", "year", "CORE_PORTAL", "year")).toBe("now");
    expect(t("CORE_PORTAL", "month", "CORE_PORTAL_PRO", "month")).toBe("now");
    expect(t("CORE", "month", "CORE_PRO", "year")).toBe("now");
  });

  it("waits for period end to remove an add-on", () => {
    expect(t("CORE_PORTAL_PRO", "year", "CORE_PRO", "year")).toBe("period_end");
    expect(t("CORE_PRO", "year", "CORE", "year")).toBe("period_end");
  });

  it("waits for period end when a change both adds and removes", () => {
    // Billing the new add-on now while the dropped one is still paid for
    // would charge for both.
    expect(t("CORE_PORTAL", "year", "CORE_PRO", "year")).toBe("period_end");
  });

  it("treats monthly → annual as now and annual → monthly as period end", () => {
    expect(t("CORE", "month", "CORE", "year")).toBe("now");
    expect(t("CORE", "year", "CORE", "month")).toBe("period_end");
    // Adding while also dropping to monthly still waits.
    expect(t("CORE", "year", "CORE_PRO", "month")).toBe("period_end");
  });

  it("cancels at period end", () => {
    expect(t("CORE_PORTAL_PRO", "year", "FREE", "year")).toBe("period_end");
  });

  it("does nothing for the same items on the same interval", () => {
    expect(t("CORE_PRO", "year", "CORE_PRO", "year")).toBe("none");
    // The retired ladder compares by items too.
    expect(t("DEFAULT", "year", "CORE_PORTAL", "year")).toBe("none");
    expect(t("LITE", "year", "CORE_PRO", "year")).toBe("now");
  });
});

describe("resolveItemPricing", () => {
  it("returns the defaults when nothing is stored", () => {
    expect(resolveItemPricing(null)).toEqual(DEFAULT_ITEM_ANNUAL_CENTS);
  });

  it("applies a stored override", () => {
    expect(resolveItemPricing(JSON.stringify({ ALL: 360_000 })).ALL).toBe(360_000);
  });

  it("falls back to the default for unparseable or invalid values", () => {
    expect(resolveItemPricing("{not json")).toEqual(DEFAULT_ITEM_ANNUAL_CENTS);
    expect(resolveItemPricing(JSON.stringify({ CORE: -1, PRO: 1.5 }))).toEqual(
      DEFAULT_ITEM_ANNUAL_CENTS
    );
  });

  it("ignores keys from the retired per-tier pricing", () => {
    // Reading a whole tier's "PRO" as the add-on would quote thousands for it.
    expect(resolveItemPricing(JSON.stringify({ LITE: 1, DEFAULT: 2 }))).toEqual(
      DEFAULT_ITEM_ANNUAL_CENTS
    );
  });
});

describe("pricing groups", () => {
  const list = DEFAULT_ITEM_ANNUAL_CENTS;

  it("substitutes the negotiated plan price", () => {
    const priced = applyGroupPricing(list, { ALL: 350_000 });
    expect(priced.ALL).toBe(350_000);
  });

  it("ignores an old Core rate — it is not a price for the whole plan", () => {
    // Under add-ons a group negotiated the $2,400 Core price. Selling
    // everything at that number would be a silent ~50% discount.
    expect(applyGroupPricing(list, { CORE: 200_000 })).toEqual(list);
    expect(groupPlanCents({ CORE: 200_000 })).toBeNull();
  });

  it("ignores anything but a positive plan price, including old per-tier keys", () => {
    expect(applyGroupPricing(list, { PRO: 1, DEFAULT: 300_000 })).toEqual(list);
    expect(applyGroupPricing(list, { ALL: 0 })).toEqual(list);
    expect(applyGroupPricing(list, null)).toEqual(list);
    expect(groupPlanCents({ ALL: 1.5 })).toBeNull();
  });

  it("accepts only a plan price", () => {
    expect(validateGroupPricing({ ALL: 350_000 })).toBeNull();
    expect(validateGroupPricing({})).toBeNull();
    expect(validateGroupPricing(null)).toBeNull();
    expect(validateGroupPricing({ CORE: 200_000 })).toMatch(/price of the plan only/);
    expect(validateGroupPricing({ PRO: 100_000 })).toMatch(/price of the plan only/);
  });

  it("rejects zero, negative and fractional plan prices", () => {
    for (const bad of [0, -5, 1.5, "200"]) {
      expect(validateGroupPricing({ ALL: bad }), String(bad)).not.toBeNull();
    }
  });
});

describe("price map keys", () => {
  it("builds the ungrouped key", () => {
    expect(itemPriceMapKey("CORE", "year")).toBe("CORE:year");
  });

  it("prefixes a group's key so the item stays the last two segments", () => {
    expect(itemPriceMapKey("CORE", "month", "marion-county")).toBe("group:marion-county:CORE:month");
  });

  it("round-trips every item and interval, grouped, archived and not", () => {
    for (const item of BILLING_ITEMS) {
      for (const interval of ["month", "year"] as const) {
        const bare = `${item}:${interval}`;
        expect(barePriceMapKey(itemPriceMapKey(item, interval))).toBe(bare);
        expect(barePriceMapKey(itemPriceMapKey(item, interval, "roe7"))).toBe(bare);
        expect(barePriceMapKey(`archived:1700000000000:${itemPriceMapKey(item, interval, "roe7")}`)).toBe(bare);
      }
    }
  });
});

describe("isPricingGroupSlug", () => {
  it("accepts lowercase alphanumerics and hyphens", () => {
    expect(isPricingGroupSlug("marion-county")).toBe(true);
    expect(isPricingGroupSlug("roe7")).toBe(true);
  });

  /* A colon would land inside the price-map key and make `itemForPriceId`
   * read the wrong item — the one failure this function exists to prevent. */
  it("refuses a slug that would corrupt a price-map key", () => {
    expect(isPricingGroupSlug("marion:county")).toBe(false);
    expect(isPricingGroupSlug("Marion")).toBe(false);
    expect(isPricingGroupSlug("-leading-hyphen")).toBe(false);
    expect(isPricingGroupSlug("")).toBe(false);
    expect(isPricingGroupSlug("a".repeat(65))).toBe(false);
    expect(isPricingGroupSlug(null)).toBe(false);
  });
});

describe("formatUsd", () => {
  it("drops the cents on whole-dollar amounts", () => {
    expect(formatUsd(200_000)).toBe("$2,000");
    expect(formatUsd(11_189)).toBe("$111.89");
  });
});

/**
 * `planLabels` in config.ts is the designated list of plans the product sells;
 * `SOLD_PLANS` adds the ordering. Two lists means two places to forget, so
 * they are asserted to agree.
 */
describe("what is sold", () => {
  it("sells exactly the plans planLabels names", () => {
    expect([...SOLD_PLANS].sort()).toEqual(Object.keys(planLabels).sort());
  });

  it("sells Free and the one paid plan", () => {
    expect(SOLD_PLANS).toEqual(["FREE", "CORE_PORTAL_PRO"]);
  });

  it("keeps the retired plans off the self-serve list", () => {
    for (const plan of ["ENTERPRISE", "LITE", "DEFAULT", "PRO", "CORE", "CORE_PORTAL", "CORE_PRO"] as const) {
      expect(isSelfServePlan(plan), plan).toBe(false);
    }
  });
});
