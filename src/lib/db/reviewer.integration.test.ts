import { readFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REVIEWER_ROLE, runReviewQuery } from "./reviewer";

/**
 * The guarantee behind the platform review tool: SQL run through
 * `runReviewQuery` cannot read a row of district data, whatever the SQL says.
 *
 * Needs a real Postgres. Set REVIEWER_TEST_DATABASE_URL to a role that may
 * create databases and roles (CI runs a postgres service for it); without it
 * the suite is skipped. It applies the real migration file to a scratch
 * database, plants a row, and then tries every way out it can think of.
 */
const ADMIN_URL = process.env.REVIEWER_TEST_DATABASE_URL;

const MIGRATION = path.resolve(
  import.meta.dirname,
  "../../../drizzle/tenant/0048_reviewer_role.sql"
);

const SECRET = "Student J. Doe — closed session";
const KEY = crypto.randomBytes(32);

describe.skipIf(!ADMIN_URL)("bd_reviewer cannot read district data", () => {
  const dbName = `bd_review_test_${crypto.randomBytes(4).toString("hex")}`;
  let ownerUri = "";
  let adminUser = "";

  const admin = async <T>(uri: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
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
    await admin(ADMIN_URL!, async (c) => {
      adminUser = (await c.query("SELECT current_user AS u")).rows[0].u;
      await c.query(`CREATE DATABASE ${dbName}`);
    });
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    ownerUri = url.toString();

    await admin(ownerUri, async (c) => {
      // Start from the state a real tenant is in after migrating: the role
      // exists and cannot log in yet.
      const sql = readFileSync(MIGRATION, "utf8");
      for (const stmt of sql.split("--> statement-breakpoint")) {
        if (stmt.trim()) await c.query(stmt);
      }
      await c.query(`ALTER ROLE ${REVIEWER_ROLE} NOLOGIN PASSWORD NULL`);
      await c.query("CREATE TABLE meetings (id serial PRIMARY KEY, title text NOT NULL)");
      await c.query("INSERT INTO meetings (title) VALUES ($1)", [SECRET]);
      await c.query("ANALYZE meetings");
    });
  });

  afterAll(async () => {
    if (!ADMIN_URL) return;
    await admin(ADMIN_URL, (c) => c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`));
  });

  it("logs in on first use, then reads the catalog", async () => {
    const r = await run("SELECT relname FROM pg_class WHERE relname = 'meetings'");
    expect(r).toMatchObject({ ok: true, rows: [["meetings"]] });
  });

  it("runs as the reviewer, not the owner", async () => {
    const r = await run("SELECT current_user, session_user");
    expect(r).toMatchObject({ ok: true, rows: [[REVIEWER_ROLE, REVIEWER_ROLE]] });
  });

  it.each([
    ["a plain select", "SELECT title FROM meetings"],
    ["a count", "SELECT count(*) FROM meetings"],
    ["copy", "COPY meetings TO STDOUT"],
    ["a function over the table", "SELECT string_agg(title, ',') FROM meetings"],
    ["a CTE", "WITH m AS (SELECT * FROM meetings) SELECT * FROM m"],
  ])("refuses to read rows: %s", async (_label, sql) => {
    const r = await run(sql);
    // 42501 insufficient_privilege: refused by the role, not by anything else.
    expect(r).toMatchObject({ ok: false, code: "42501" });
    expect(JSON.stringify(r)).not.toContain("Student");
  });

  it("does not see column statistics, which carry sample values", async () => {
    const r = await run(
      "SELECT most_common_vals::text, histogram_bounds::text FROM pg_stats WHERE tablename = 'meetings'"
    );
    expect(r).toMatchObject({ ok: true, rows: [] });
  });

  it.each([
    ["set_config to the owner", () => `SELECT set_config('role', '${adminUser}', true)`],
    ["SET ROLE", () => `SET ROLE ${adminUser}`],
    ["SET SESSION AUTHORIZATION", () => `SET SESSION AUTHORIZATION ${adminUser}`],
  ])("cannot become another role: %s", async (_label, sql) => {
    const r = await run(sql());
    expect(r).toMatchObject({ ok: false, code: "42501" });
  });

  it("refuses a second statement smuggled into the text", async () => {
    const r = await run("SELECT 1; SELECT title FROM meetings");
    // 42601: the extended protocol refuses more than one command.
    expect(r).toMatchObject({ ok: false, code: "42601" });
    expect(JSON.stringify(r)).not.toContain("Student");
  });

  it.each([
    ["insert", "INSERT INTO meetings (title) VALUES ('x')"],
    ["temp table", "CREATE TEMP TABLE t (x int)"],
    ["create table", "CREATE TABLE t (x int)"],
    ["read a server file", "SELECT pg_read_file('/etc/hostname')"],
  ])("cannot write or reach the server: %s", async (_label, sql) => {
    const r = await run(sql);
    // 25006 read_only_sql_transaction or 42501 insufficient_privilege.
    expect(r.ok).toBe(false);
    expect(["25006", "42501"]).toContain(!r.ok && r.code);
  });

  it("leaves the planted row untouched", async () => {
    const rows = await admin(ownerUri, async (c) => (await c.query("SELECT title FROM meetings")).rows);
    expect(rows).toEqual([{ title: SECRET }]);
  });

  it("repairs its own login after the password changes (key rotation)", async () => {
    await admin(ownerUri, (c) => c.query(`ALTER ROLE ${REVIEWER_ROLE} PASSWORD 'something-else-entirely'`));
    const r = await run("SELECT 1 AS one");
    expect(r).toMatchObject({ ok: true, rows: [[1]] });
  });
});
