import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runReviewQuery } from "./reviewer";
import { REVIEWER_COLUMN_GRANTS } from "./reviewer-grants";

/**
 * Migration 0049 against a real Postgres: every table it touches is built from
 * the current tenant schema snapshot, both reviewer migrations are applied as
 * written, and then the granted columns must read while everything else —
 * other columns, SELECT *, ungranted tables — is still refused.
 *
 * Skipped without REVIEWER_TEST_DATABASE_URL (CI provides one).
 */
const ADMIN_URL = process.env.REVIEWER_TEST_DATABASE_URL;
const tenantDir = path.resolve(import.meta.dirname, "../../../drizzle/tenant");
const KEY = crypto.randomBytes(32);

describe.skipIf(!ADMIN_URL)("bd_reviewer column grants (0049)", () => {
  const dbName = `bd_grants_test_${crypto.randomBytes(4).toString("hex")}`;
  let ownerUri = "";

  const withClient = async <T>(uri: string, fn: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: uri });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };
  const run = (sql: string) => runReviewQuery(ownerUri, sql, KEY);

  beforeAll(async () => {
    await withClient(ADMIN_URL!, (c) => c.query(`CREATE DATABASE ${dbName}`));
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    ownerUri = url.toString();

    const snapFile = readdirSync(path.join(tenantDir, "meta"))
      .filter((f) => /^\d{4}_snapshot\.json$/.test(f))
      .sort()
      .at(-1)!;
    const snapshot = JSON.parse(readFileSync(path.join(tenantDir, "meta", snapFile), "utf8")) as {
      tables: Record<string, { columns: Record<string, unknown> }>;
    };

    await withClient(ownerUri, async (c) => {
      // Every granted table with all of its real columns (as text: grants do
      // not care about types), plus one table with no grants at all.
      for (const table of [...Object.keys(REVIEWER_COLUMN_GRANTS), "agenda_item_reviews"]) {
        const cols = Object.keys(snapshot.tables[`public.${table}`].columns);
        await c.query(`CREATE TABLE "${table}" (${cols.map((col) => `"${col}" text`).join(", ")})`);
      }
      await c.query(
        `INSERT INTO users (id, name, email, phone, password_hash, role)
         VALUES ('u1', 'Pat Board', 'pat@district.org', '555-0100', 'hash', 'BOARD_MEMBER')`
      );
      await c.query(
        `INSERT INTO meetings (id, title, location, status, podcast_script)
         VALUES ('m1', 'Regular Meeting', 'Board Room', 'PUBLISHED', 'script text')`
      );
      await c.query(
        `INSERT INTO agenda_items (id, title, description, status) VALUES ('i1', 'Student J. Doe', 'closed', 'DRAFT')`
      );
      for (const file of ["0048_reviewer_role.sql", "0049_reviewer_column_grants.sql"]) {
        const sql = readFileSync(path.join(tenantDir, file), "utf8");
        for (const stmt of sql.split("--> statement-breakpoint")) if (stmt.trim()) await c.query(stmt);
      }
    });
  });

  afterAll(async () => {
    if (!ADMIN_URL) return;
    await withClient(ADMIN_URL, (c) => c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`));
  });

  it("reads the granted people and meeting columns", async () => {
    expect(await run("SELECT name, email, role FROM users")).toMatchObject({
      ok: true,
      rows: [["Pat Board", "pat@district.org", "BOARD_MEMBER"]],
    });
    expect(await run("SELECT title, location, status FROM meetings")).toMatchObject({
      ok: true,
      rows: [["Regular Meeting", "Board Room", "PUBLISHED"]],
    });
    expect(await run("SELECT id, status FROM agenda_items")).toMatchObject({ ok: true, rows: [["i1", "DRAFT"]] });
  });

  it.each([
    ["a phone number", "SELECT phone FROM users"],
    ["a password hash", "SELECT password_hash FROM users"],
    ["SELECT * on a granted table", "SELECT * FROM users"],
    ["an agenda item title", "SELECT title FROM agenda_items"],
    ["agenda item text", "SELECT description FROM agenda_items"],
    ["the podcast script", "SELECT podcast_script FROM meetings"],
    ["a table with no grants", "SELECT id FROM agenda_item_reviews"],
  ])("still refuses %s", async (_label, sql) => {
    const r = await run(sql);
    expect(r).toMatchObject({ ok: false, code: "42501" });
    expect(JSON.stringify(r)).not.toMatch(/Student|555-0100|hash|script text/);
  });
});
