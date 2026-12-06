/**
 * Combined migration runner that replaces both the seed script and drizzle-kit migrate.
 * Uses the programmatic drizzle-orm migrator directly.
 *
 * Handles the case where the DB already has tables from a prior deployment
 * but no __drizzle_migrations journal — seeds the journal first so the
 * migrator skips already-applied migrations.
 */
import { readFileSync } from "fs";
import { createHash } from "crypto";
import pkg from "pg";
const { Pool } = pkg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

const pool = new Pool({ connectionString, max: 1 });

try {
  // Step 1: Check if we need to seed the migrations journal
  const hasTables = await pool.query(`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name NOT IN ('__drizzle_migrations')
    ) AS exists
  `);

  if (hasTables.rows[0].exists) {
    // DB has application tables — ensure the journal exists in the drizzle schema
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);

    const journalCount = await pool.query(
      `SELECT count(*)::int AS cnt FROM "drizzle"."__drizzle_migrations"`
    );

    if (journalCount.rows[0].cnt === 0) {
      // Journal table is empty but DB has tables — seed all known migrations
      console.log("run-migrations: existing DB without journal entries, seeding...");
      const journal = JSON.parse(readFileSync("./drizzle/control/meta/_journal.json", "utf-8"));

      for (const entry of journal.entries) {
        const sqlContent = readFileSync(`./drizzle/control/${entry.tag}.sql`, "utf-8");
        const hash = createHash("sha256").update(sqlContent).digest("hex");
        await pool.query(
          `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)`,
          [hash, entry.when]
        );
      }
      console.log(`run-migrations: seeded ${journal.entries.length} migration records.`);
    } else {
      console.log(`run-migrations: journal has ${journalCount.rows[0].cnt} entries, proceeding.`);
    }
  }

  // Step 2 removed: control DB no longer carries legacy role/meeting enums.
  // Tenant DBs get their enums from drizzle/tenant/0000.

  // Step 2: Run migrations using the programmatic drizzle-orm migrator
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");

  const db = drizzle(pool);
  console.log("run-migrations: applying migrations...");
  await migrate(db, { migrationsFolder: "./drizzle/control" });
  console.log("run-migrations: complete.");
} finally {
  await pool.end();
}
