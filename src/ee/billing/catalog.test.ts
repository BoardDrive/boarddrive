import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `syncCatalog` under one sold plan: it mints the ALL item's prices (and a
 * group's), and retires every live price for the add-on items it no longer
 * sells — moving each to an `archived:` key so `itemForPriceId()` still reads
 * the line of a district subscribed to it. Stripe and the platform settings
 * are mocked.
 */

const settings: Record<string, string | null> = {};
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (key: string) => settings[key] ?? null,
  setPlatformSetting: async (key: string, value: string) => {
    settings[key] = value;
  },
}));

let groups: { slug: string; name: string; annualCents: unknown }[] = [];
vi.mock("@/lib/billing/pricing-groups", () => ({
  listPricingGroups: async () => groups,
}));

const live = new Map<string, { active: boolean; unit_amount: number; interval: string; product: string }>();
let minted = 0;
const pricesUpdate = vi.fn(async (id: string, params: { active: boolean }) => {
  const price = live.get(id);
  if (price) price.active = params.active;
  return {};
});
const stripe = {
  products: {
    retrieve: async (id: string) => ({ id, deleted: false }),
    update: async () => ({}),
    create: async () => ({ id: "prod_all" }),
  },
  prices: {
    retrieve: async (id: string) => {
      const p = live.get(id);
      if (!p) throw new Error("no such price");
      return { id, active: p.active, unit_amount: p.unit_amount, recurring: { interval: p.interval }, product: p.product };
    },
    create: async (params: { unit_amount: number; recurring: { interval: string }; product: string }) => {
      const id = `price_new_${++minted}`;
      live.set(id, { active: true, unit_amount: params.unit_amount, interval: params.recurring.interval, product: params.product });
      return { id };
    },
    update: pricesUpdate,
  },
};
vi.mock("./stripe", () => ({ requireStripe: async () => stripe }));

const { itemForPriceId, syncCatalog } = await import("./catalog");

function seedLegacy() {
  const legacy: Record<string, string> = {
    "CORE:year": "price_core_y",
    "CORE:month": "price_core_m",
    "PORTAL:year": "price_portal_y",
    "PRO:year": "price_pro_y",
    "group:marion:CORE:year": "price_core_marion_y",
    "archived:1700000000000:CORE:year": "price_core_older_y",
  };
  for (const id of Object.values(legacy)) {
    live.set(id, { active: !id.includes("older"), unit_amount: 1, interval: "year", product: "prod_core" });
  }
  settings.stripeItemPriceMap = JSON.stringify(legacy);
  settings.stripeItemProductMap = JSON.stringify({ CORE: "prod_core" });
}

beforeEach(() => {
  for (const key of Object.keys(settings)) delete settings[key];
  live.clear();
  minted = 0;
  groups = [];
  vi.clearAllMocks();
});

describe("syncCatalog", () => {
  it("mints the plan at $4,000 a year and $334 a month", async () => {
    const results = await syncCatalog();
    expect(results.map((r) => [r.item, r.interval, r.unitAmount])).toEqual([
      ["ALL", "month", 33_400],
      ["ALL", "year", 400_000],
    ]);
    const map = JSON.parse(settings.stripeItemPriceMap!);
    expect(map["ALL:year"]).toBeTruthy();
    expect(map["ALL:month"]).toBeTruthy();
  });

  it("retires every live add-on price, list and group, and keeps reading them", async () => {
    seedLegacy();
    await syncCatalog();
    const map: Record<string, string> = JSON.parse(settings.stripeItemPriceMap!);

    for (const key of ["CORE:year", "CORE:month", "PORTAL:year", "PRO:year", "group:marion:CORE:year"]) {
      expect(map[key], key).toBeUndefined();
    }
    for (const id of ["price_core_y", "price_core_m", "price_portal_y", "price_pro_y", "price_core_marion_y"]) {
      expect(live.get(id)?.active, id).toBe(false);
      expect(Object.entries(map).some(([k, v]) => v === id && k.startsWith("archived:")), id).toBe(true);
    }
    // A subscriber's line still resolves after its price is retired.
    expect(await itemForPriceId("price_pro_y")).toEqual({ item: "PRO", interval: "year" });
    expect(await itemForPriceId("price_core_marion_y")).toEqual({ item: "CORE", interval: "year" });
    // An already-archived entry is left exactly where it was.
    expect(map["archived:1700000000000:CORE:year"]).toBe("price_core_older_y");
  });

  it("mints a group's rate for the plan, and ignores an old Core rate", async () => {
    groups = [
      { slug: "marion", name: "Marion", annualCents: { ALL: 350_000 } },
      { slug: "boone", name: "Boone", annualCents: { CORE: 200_000 } },
    ];
    const results = await syncCatalog();
    const grouped = results.filter((r) => r.groupSlug);
    expect(grouped.map((r) => [r.groupSlug, r.interval, r.unitAmount])).toEqual([
      ["marion", "month", 29_200],
      ["marion", "year", 350_000],
    ]);
  });

  it("is idempotent — a second run mints nothing and retires nothing", async () => {
    seedLegacy();
    await syncCatalog();
    const before = settings.stripeItemPriceMap;
    const mintedBefore = minted;
    pricesUpdate.mockClear();
    const results = await syncCatalog();
    expect(results.every((r) => r.action === "reused")).toBe(true);
    expect(minted).toBe(mintedBefore);
    expect(pricesUpdate).not.toHaveBeenCalled();
    expect(settings.stripeItemPriceMap).toBe(before);
  });
});
