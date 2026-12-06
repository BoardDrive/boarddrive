import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_COLUMNS,
  grantStatements,
  REVIEWER_COLUMN_GRANTS,
  TITLE_ALLOWED_ON,
} from "./reviewer-grants";

const tenantDir = path.resolve(import.meta.dirname, "../../../drizzle/tenant");
const migration = readFileSync(path.join(tenantDir, "0049_reviewer_column_grants.sql"), "utf8");

// The newest snapshot is the current tenant schema.
const latestSnapshot = readdirSync(path.join(tenantDir, "meta"))
  .filter((f) => /^\d{4}_snapshot\.json$/.test(f))
  .sort()
  .at(-1)!;
const snapshot = JSON.parse(readFileSync(path.join(tenantDir, "meta", latestSnapshot), "utf8")) as {
  tables: Record<string, { columns: Record<string, unknown> }>;
};

describe("bd_reviewer column grants", () => {
  it("migration 0049 grants exactly the list", () => {
    const granted = migration.split("\n").filter((l) => l.startsWith("GRANT"));
    expect(granted).toEqual(grantStatements());
  });

  it("grants only columns that exist (a typo would fail the fleet migration and the build)", () => {
    for (const [table, cols] of Object.entries(REVIEWER_COLUMN_GRANTS)) {
      const real = snapshot.tables[`public.${table}`];
      expect(real, `table ${table}`).toBeDefined();
      for (const c of cols) expect(Object.keys(real.columns), `${table}.${c}`).toContain(c);
    }
  });

  it("never grants free text, contact details beyond email, credentials or file pointers", () => {
    for (const [table, cols] of Object.entries(REVIEWER_COLUMN_GRANTS)) {
      for (const c of cols) {
        expect(FORBIDDEN_COLUMNS.has(c), `${table}.${c}`).toBe(false);
        if (c === "title") expect(TITLE_ALLOWED_ON.has(table), `${table}.title`).toBe(true);
      }
    }
  });

  it("grants columns, never whole tables", () => {
    expect(migration).not.toMatch(/GRANT\s+SELECT\s+ON/i);
    expect(migration).not.toMatch(/ALL\s+TABLES/i);
    expect(migration).not.toMatch(/GRANT\s+(INSERT|UPDATE|DELETE|ALL)/i);
  });
});
