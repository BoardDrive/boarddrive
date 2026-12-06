import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stand-in control DB. Every query chain (`select`, `insert`, `update`,
 * `delete`) is recorded as a list of method calls and, when awaited, resolves
 * the next queued result — so a test says what the database answers, in the
 * order the module asks, and then reads back what it was asked.
 */
interface Call {
  method: string;
  args: unknown[];
}
const queries: Call[][] = [];
const results: unknown[][] = [];

function chain(calls: Call[]): unknown {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          const next = results.shift();
          if (!next) throw new Error(`unexpected query: ${calls.map((c) => c.method).join(".")}`);
          return (resolve: (value: unknown) => void) => resolve(next);
        }
        return (...args: unknown[]) => {
          calls.push({ method: String(prop), args });
          return chain(calls);
        };
      },
    }
  );
}

const fakeDb = new Proxy(
  {},
  {
    get(_target, prop) {
      return (...args: unknown[]) => {
        const calls: Call[] = [{ method: String(prop), args }];
        queries.push(calls);
        return chain(calls);
      };
    },
  }
);

vi.mock("@/lib/db/control", () => ({ getControlDb: () => fakeDb }));

// Readable predicates instead of drizzle SQL objects, so a test can say which
// column a query filtered on and with what.
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const col = (c: unknown) => (c as { name: string }).name;
  return {
    ...actual,
    eq: (c: unknown, value: unknown) => ({ eq: [col(c), value] }),
    inArray: (c: unknown, values: unknown) => ({ inArray: [col(c), values] }),
    and: (...parts: unknown[]) => ({ and: parts }),
    asc: (c: unknown) => ({ asc: col(c) }),
  };
});

const {
  addPricingGroupDomains,
  listPricingGroups,
  pricingGroupForEmailDomain,
  pricingGroupForTenant,
  removePricingGroupDomain,
} = await import("./pricing-groups");

const GROUP = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";

function argsOf(query: Call[], method: string): unknown[] | undefined {
  return query.find((call) => call.method === method)?.args;
}

beforeEach(() => {
  queries.length = 0;
  results.length = 0;
});

describe("addPricingGroupDomains", () => {
  it("refuses personal and malformed entries without touching the database", async () => {
    const report = await addPricingGroupDomains(GROUP, "pat@gmail.com, not-an@address, x@yahoo.com");

    expect(report).toEqual({
      added: [],
      alreadyHere: [],
      taken: [],
      personal: ["gmail.com", "yahoo.com"],
      invalid: ["not-an@address"],
    });
    expect(queries).toHaveLength(0);
  });

  it("inserts every candidate for this group, normalized and deduplicated", async () => {
    results.push([{ domain: "d901.org" }, { domain: "marion.k12.il.us" }]);

    const report = await addPricingGroupDomains(
      GROUP,
      "Pat Doe <pat@D901.org>\nlee@marion.k12.il.us; https://www.d901.org/staff"
    );

    expect(report.added).toEqual(["d901.org", "marion.k12.il.us"]);
    expect(queries).toHaveLength(1);
    const [insert] = queries;
    expect(argsOf(insert, "values")).toEqual([
      [
        { domain: "d901.org", pricingGroupId: GROUP },
        { domain: "marion.k12.il.us", pricingGroupId: GROUP },
      ],
    ]);
    // The primary key decides a conflict, not a read-then-write check.
    expect(argsOf(insert, "onConflictDoNothing")).toEqual([]);
  });

  it("reports added domains in the order they were pasted, not the order returned", async () => {
    results.push([{ domain: "c.org" }, { domain: "a.org" }, { domain: "b.org" }]);

    const report = await addPricingGroupDomains(GROUP, "a.org b.org c.org");

    expect(report.added).toEqual(["a.org", "b.org", "c.org"]);
  });

  it("splits conflicts into ones this group holds and ones another group holds", async () => {
    results.push([{ domain: "new.org" }]);
    results.push([
      { domain: "taken.org", pricingGroupId: OTHER, groupName: "Lake County ROE" },
      { domain: "mine.org", pricingGroupId: GROUP, groupName: "Marion County ROE" },
    ]);

    const report = await addPricingGroupDomains(GROUP, "mine.org new.org taken.org pat@gmail.com");

    expect(report).toEqual({
      added: ["new.org"],
      alreadyHere: ["mine.org"],
      taken: [{ domain: "taken.org", groupName: "Lake County ROE" }],
      personal: ["gmail.com"],
      invalid: [],
    });
    // The owner lookup asks only about what the insert did not take.
    expect(argsOf(queries[1], "where")).toEqual([
      { inArray: ["domain", ["mine.org", "taken.org"]] },
    ]);
  });

  it("drops a conflicted domain that vanished before the owner lookup", async () => {
    // Removed concurrently between the insert and the read: it was neither
    // added nor is it held by anyone, so it must not be reported as either.
    results.push([]);
    results.push([]);

    const report = await addPricingGroupDomains(GROUP, "gone.org");

    expect(report.added).toEqual([]);
    expect(report.alreadyHere).toEqual([]);
    expect(report.taken).toEqual([]);
  });

  it("skips the owner lookup when everything was added", async () => {
    results.push([{ domain: "a.org" }]);

    await addPricingGroupDomains(GROUP, "a.org");

    expect(queries).toHaveLength(1);
  });
});

describe("removePricingGroupDomain", () => {
  it("deletes the normalized domain, scoped to the group", async () => {
    results.push([{ domain: "d901.org" }]);

    expect(await removePricingGroupDomain(GROUP, "  Pat@WWW.D901.org ")).toBe(true);
    expect(argsOf(queries[0], "where")).toEqual([
      { and: [{ eq: ["domain", "d901.org"] }, { eq: ["pricing_group_id", GROUP] }] },
    ]);
  });

  it("answers false when nothing matched (another group's claim, or already gone)", async () => {
    results.push([]);

    expect(await removePricingGroupDomain(GROUP, "d901.org")).toBe(false);
  });

  it("answers false for input that is not a domain, without a query", async () => {
    expect(await removePricingGroupDomain(GROUP, "not a domain")).toBe(false);
    expect(queries).toHaveLength(0);
  });
});

describe("pricingGroupForEmailDomain", () => {
  const group = { id: GROUP, slug: "marion", name: "Marion County ROE", annualCents: { ALL: 200000 } };

  it("looks up the exact domain of an address and returns its group", async () => {
    results.push([{ pricingGroupId: GROUP }]);
    results.push([group]);

    expect(await pricingGroupForEmailDomain("Lee@Sub.D901.org")).toEqual(group);
    // Exact match only: the subdomain is looked up as itself, never its parent.
    expect(argsOf(queries[0], "where")).toEqual([{ eq: ["domain", "sub.d901.org"] }]);
    expect(argsOf(queries[1], "where")).toEqual([{ eq: ["id", GROUP] }]);
  });

  it("returns null when no group claims the domain", async () => {
    results.push([]);

    expect(await pricingGroupForEmailDomain("lee@d901.org")).toBeNull();
    expect(queries).toHaveLength(1);
  });

  it("returns null for input with no domain, without a query", async () => {
    expect(await pricingGroupForEmailDomain("")).toBeNull();
    expect(queries).toHaveLength(0);
  });
});

describe("pricingGroupForTenant", () => {
  it("returns null for a district on list price without a second read", async () => {
    results.push([{ pricingGroupId: null }]);

    expect(await pricingGroupForTenant("tenant-1")).toBeNull();
    expect(queries).toHaveLength(1);
  });

  it("returns null for an unknown district", async () => {
    results.push([]);

    expect(await pricingGroupForTenant("missing")).toBeNull();
  });
});

describe("listPricingGroups", () => {
  it("counts members and gathers domains per group", async () => {
    results.push([
      { id: GROUP, name: "Lake County ROE" },
      { id: OTHER, name: "Marion County ROE" },
    ]);
    results.push([
      { id: "t1", pricingGroupId: GROUP },
      { id: "t2", pricingGroupId: null },
      { id: "t3", pricingGroupId: GROUP },
    ]);
    results.push([
      { domain: "a.org", pricingGroupId: GROUP },
      { domain: "b.org", pricingGroupId: GROUP },
    ]);

    const groups = await listPricingGroups();

    expect(groups).toEqual([
      { id: GROUP, name: "Lake County ROE", memberCount: 2, domains: ["a.org", "b.org"] },
      // A group nobody buys through and no domain enrols into still lists.
      { id: OTHER, name: "Marion County ROE", memberCount: 0, domains: [] },
    ]);
  });
});
