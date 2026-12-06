import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";

/**
 * Regression for the cold-start race: two runners against one database. Needs
 * a Postgres server (with pgvector, like the tenant migrations); skipped
 * unless MIGRATION_RACE_TEST_URL points at an admin connection to one.
 */
const adminUrl = process.env.MIGRATION_RACE_TEST_URL;

describe.skipIf(!adminUrl)("runDrizzleMigrations under concurrency", () => {
  it("lets two simultaneous runs both finish with every migration applied once", async () => {
    const pg = (await import("pg")).default;
    const name = `bd_race_${randomBytes(4).toString("hex")}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    try {
      const url = new URL(adminUrl!);
      url.pathname = `/${name}`;
      const { runDrizzleMigrations } = await import("./run-drizzle-migrations");
      await Promise.all([
        runDrizzleMigrations(url.toString(), "./drizzle/tenant"),
        runDrizzleMigrations(url.toString(), "./drizzle/tenant"),
      ]);
      const db = new pg.Client({ connectionString: url.toString() });
      await db.connect();
      const applied = await db.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
      await db.end();
      const journal = (await import("node:fs")).readFileSync("./drizzle/tenant/meta/_journal.json", "utf8");
      expect(applied.rows[0].n).toBe(JSON.parse(journal).entries.length);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    }
  }, 120_000);
});
