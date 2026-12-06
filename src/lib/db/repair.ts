import { loadEnvConfig } from "@next/env";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

loadEnvConfig(process.cwd());

async function main() {
  const hashOnly = process.argv.includes("--hash-only");
  const folderArg = process.argv.find((a) => a.startsWith("--folder="))?.slice("--folder=".length);
  const urlArg = process.argv.find((a) => a.startsWith("--url="))?.slice("--url=".length);
  const connectionString = urlArg || process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set (or pass --url=...)");

  const isNeon = connectionString.includes("neon.tech");
  let pool: { query: (text: string, params?: unknown[]) => Promise<{ rows: { hash: string }[] }>; end: () => Promise<void> };

  if (isNeon) {
    const { Pool, neonConfig } = await import("@neondatabase/serverless");
    if (!neonConfig.webSocketConstructor) {
      const ws = (await import("ws")).default;
      neonConfig.webSocketConstructor = ws as unknown as typeof WebSocket;
    }
    pool = new Pool({ connectionString }) as unknown as typeof pool;
  } else {
    const pg = await import("pg");
    pool = new pg.default.Pool({ connectionString }) as unknown as typeof pool;
  }

  // Default to the control journal; tenant DBs are repaired with
  // --folder=drizzle/tenant --url=<tenant connection string>.
  const migrationsFolder = folderArg ?? "./drizzle/control";
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")
  ) as { entries: { idx: number; when: number; tag: string }[] };

  await pool.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);

  const { rows } = await pool.query(`SELECT hash FROM drizzle.__drizzle_migrations`);
  const applied = new Set(rows.map((r) => r.hash));

  let repaired = 0;
  let alreadySynced = 0;
  for (const entry of journal.entries) {
    const sqlPath = path.join(migrationsFolder, `${entry.tag}.sql`);
    const content = fs.readFileSync(sqlPath, "utf8");
    const hash = crypto.createHash("sha256").update(content).digest("hex");

    if (applied.has(hash)) {
      alreadySynced++;
      continue;
    }

    console.log(`Repairing ${entry.tag} (when=${entry.when})${hashOnly ? " [hash-only]" : ""}`);
    if (!hashOnly) {
      const statements = content
        .split(/-->\s*statement-breakpoint/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const stmt of statements) {
        try {
          await pool.query(stmt);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("already exists") || msg.includes("duplicate")) {
            console.log(`  (already applied) ${stmt.split("\n")[0].slice(0, 80)}`);
            continue;
          }
          throw err;
        }
      }
    }
    await pool.query(
      `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
      [hash, String(entry.when)]
    );
    repaired++;
  }

  console.log(`\nDone. Repaired ${repaired} migration(s), ${alreadySynced} already in sync.${hashOnly ? " (hash-only mode — no SQL replayed)" : ""}`);
  await pool.end();
}

main().catch((err) => {
  console.error("Repair failed:", err);
  process.exit(1);
});
