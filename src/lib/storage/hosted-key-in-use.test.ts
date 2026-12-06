import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

vi.mock("@/lib/db/tenant-db", () => ({}));

const { HOSTED_KEY_SOURCES } = await import("./hosted-key-columns");
const { hostedKeyInUse } = await import("./hosted-key-in-use");

type AnyTable = Parameters<typeof getTableName>[0];

/** A db whose select() finds a row only in the named tables. */
function fakeDb(claimedIn: string[] = []) {
  const queried: string[] = [];
  const db = {
    select: () => ({
      from: (table: AnyTable) => ({
        where: () => ({
          limit: async () => {
            const name = getTableName(table);
            queried.push(name);
            return claimedIn.includes(name) ? [{ storageKey: "k" }] : [];
          },
        }),
      }),
    }),
  };
  return { db: db as never, queried };
}

const KEY = "tenants/t1/incoming/attachments/m1/s1/i1/u1/report.pdf";

describe("hostedKeyInUse", () => {
  it("is false for a key nothing records (an abandoned upload)", async () => {
    expect(await hostedKeyInUse(fakeDb().db, KEY)).toBe(false);
  });

  it("is true for a live attachment's key", async () => {
    expect(await hostedKeyInUse(fakeDb(["attachments"]).db, KEY)).toBe(true);
  });

  it("asks every table that holds hosted keys", async () => {
    const { db, queried } = fakeDb();
    await hostedKeyInUse(db, KEY);
    expect(queried.length).toBe(HOSTED_KEY_SOURCES.length);
    for (const { table } of HOSTED_KEY_SOURCES) {
      expect(queried).toContain(getTableName(table));
    }
  });
});
