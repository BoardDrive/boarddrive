import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const executed: string[] = [];
let answers: Record<string, unknown>[][] = [];

vi.mock("@/lib/platform/tenant-list", () => ({
  listPlatformTenants: async () => ({
    currentSchemaHash: "h1",
    data: [
      {
        id: "11111111-1111-1111-1111-111111111111",
        slug: "lhs",
        name: "District",
        status: "ACTIVE",
        plan: "CORE_PORTAL_PRO",
        pricingGroupId: null,
        neonProjectId: "proj-secret-ish",
        schemaHash: "h1",
        lastMigratedAt: null,
        lastMigrationError: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  }),
}));

const dialect = new PgDialect();
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    execute: async (q: SQL) => {
      executed.push(dialect.sqlToQuery(q).sql);
      return { rows: answers.shift() ?? [] };
    },
  }),
}));

vi.mock("@/lib/db/reviewer", () => ({
  runTenantReviewQuery: async (id: string, sql: unknown) => ({ ok: true, id, sql }),
}));

const { isSafeStatement, listDistrictsTool, rowCountTool, runSqlTool, topQueriesTool } = await import(
  "./db-tools"
);

beforeEach(() => {
  executed.length = 0;
  answers = [];
});

describe("isSafeStatement", () => {
  it("keeps normalized DML", () => {
    expect(isSafeStatement('select "id" from "meetings" where "id" = $1')).toBe(true);
    expect(isSafeStatement("WITH x AS (SELECT 1) SELECT * FROM x")).toBe(true);
    expect(isSafeStatement('update "users" set "name" = $1')).toBe(true);
  });

  it("drops anything that can carry a literal or is not DML", () => {
    expect(isSafeStatement("ALTER ROLE bd_reviewer WITH LOGIN PASSWORD 'pw'")).toBe(false);
    expect(isSafeStatement("SET search_path = public")).toBe(false);
    expect(isSafeStatement("select * from users where email = 'a@b.c'")).toBe(false);
    expect(isSafeStatement("SELECT query FROM pg_stat_statements")).toBe(false);
  });
});

describe("listDistrictsTool", () => {
  it("returns registry fields only", async () => {
    const r = await listDistrictsTool();
    expect(r.districts).toEqual([
      expect.objectContaining({ slug: "lhs", schemaCurrent: true }),
    ]);
    expect(JSON.stringify(r)).not.toContain("proj-secret-ish");
  });
});

describe("district resolution", () => {
  it("accepts a slug or an id, and refuses anything else", async () => {
    expect(await runSqlTool({ district: "lhs", sql: "select 1" })).toMatchObject({ ok: true });
    expect(
      await runSqlTool({ district: "11111111-1111-1111-1111-111111111111", sql: "select 1" })
    ).toMatchObject({ district: "lhs" });
    expect(await runSqlTool({ district: "nope", sql: "select 1" })).toHaveProperty("error");
    expect(await runSqlTool({ district: 5, sql: "select 1" })).toHaveProperty("error");
  });
});

describe("rowCountTool", () => {
  it("refuses a name that is not a plain identifier, before any query", async () => {
    for (const table of ['meetings"; drop table x; --', "public.meetings", "Meetings", ""]) {
      expect(await rowCountTool({ district: "lhs", table })).toHaveProperty("error");
    }
    expect(executed).toEqual([]);
  });

  it("counts only a table the catalog lists, quoted as an identifier", async () => {
    answers = [[{ n: 1 }], [{ n: "42" }]];
    expect(await rowCountTool({ district: "lhs", table: "meetings" })).toEqual({
      district: "lhs",
      table: "meetings",
      rows: 42,
    });
    expect(executed[1]).toBe('SELECT count(*) AS n FROM "public"."meetings"');
  });

  it("says so when the table does not exist, without counting", async () => {
    answers = [[{ n: 0 }]];
    expect(await rowCountTool({ district: "lhs", table: "nope" })).toHaveProperty("error");
    expect(executed).toHaveLength(1);
  });
});

describe("topQueriesTool", () => {
  it("returns only safe statements", async () => {
    answers = [
      [{ present: true }],
      [
        { query: 'select * from "meetings" where "id" = $1', calls: "3", total_ms: "10.4", mean_ms: "3.47", rows: "3" },
        { query: "ALTER ROLE x PASSWORD 'pw'", calls: 1, total_ms: 99, mean_ms: 99, rows: 0 },
      ],
    ];
    const r = await topQueriesTool({ district: "lhs" });
    expect(r.queries).toEqual([
      { query: 'select * from "meetings" where "id" = $1', calls: 3, totalMs: 10, meanMs: 3.47, rows: 3 },
    ]);
    expect(JSON.stringify(r)).not.toContain("pw");
  });

  it("explains when pg_stat_statements is missing", async () => {
    answers = [[{ present: false }]];
    expect(await topQueriesTool({ district: "lhs" })).toHaveProperty("error");
  });
});
