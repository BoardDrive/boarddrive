import { describe, it, expect } from "vitest";
import { getTableName, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/lib/db/schema";
import { HOSTED_KEY_SOURCES } from "./hosted-key-columns";

/**
 * The orphan sweep deletes any object under `incoming/` older than a day that
 * no row claims. It learns what is claimed from HOSTED_KEY_SOURCES, so a table
 * that stores hosted keys but is missing from that list has its files deleted
 * 24 hours after upload.
 *
 * This asserts the list against the schema itself rather than against a
 * hardcoded expectation, so it keeps working as tables are added: whoever adds
 * the next `storage_key` column gets a failing test naming exactly what to do,
 * instead of a silent data-loss bug a day later in production.
 */
describe("HOSTED_KEY_SOURCES", () => {
  // `as unknown[]` because the schema module also exports non-table values
  // (the pgvector customType among them) whose types defeat the narrowing.
  // Any column holding a hosted key: `storage_key`, or a named one such as
  // `audio_storage_key`.
  const keyColumns = (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => is(value, PgTable))
    .flatMap((table) =>
      getTableConfig(table)
        .columns.filter((column) => column.name.endsWith("storage_key"))
        .map((column) => `${getTableName(table)}.${column.name}`)
    )
    .sort();

  it("covers every hosted-key column in the tenant schema", () => {
    const covered = HOSTED_KEY_SOURCES.map(
      ({ table, column }) => `${getTableName(table)}.${column.name}`
    ).sort();
    expect(covered).toEqual(keyColumns);
  });

  it("claims uploaded meeting audio only until it expires", () => {
    const audio = HOSTED_KEY_SOURCES.find(({ column }) => column.name === "audio_storage_key");
    expect(audio?.stillClaimed).toBeTypeOf("function");
  });

  it("includes policy_documents, whose manuals the sweep would otherwise delete", () => {
    const covered = HOSTED_KEY_SOURCES.map(({ table }) => getTableName(table));
    expect(covered).toContain("policy_documents");
  });

  it("pairs each column with its own table", () => {
    for (const { table, column } of HOSTED_KEY_SOURCES) {
      expect(column.name.endsWith("storage_key")).toBe(true);
      expect(getTableName(column.table as PgTable)).toBe(getTableName(table));
    }
  });
});
