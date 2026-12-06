import { withMigrationLock, type LockClient } from "./migration-lock";

/**
 * Shared drizzle migration runner — the one place that knows how to pick the
 * driver (Neon serverless vs pg), set up websockets, run migrations, and
 * optionally verify the journal. Used by the control-DB migrators
 * (migrate-control.ts at build, instrumentation.ts at boot) and the tenant
 * provisioning/fleet path (provision-tenant.ts).
 */

interface RunOptions {
  /** Statements run before the migrator; "already exists" / "does not exist" ignored. */
  preSql?: string[];
  /** Verify journal hashes against __drizzle_migrations afterwards. */
  verify?: boolean;
  /** Treat "type already exists" migrate failures as a warning (legacy
   * enum replays); verification is skipped when that happens. */
  tolerateExistingTypes?: boolean;
}

/**
 * The lock must live on a session, and Neon's `-pooler` endpoint (PgBouncer in
 * transaction mode) does not keep one: the lock lands on whichever backend ran
 * that statement and the unlock may run on another, leaking it until PgBouncer
 * recycles the backend. DATABASE_URL on the Vercel integration is the pooled
 * host, so take the lock on the direct endpoint. Non-Neon URIs pass through.
 */
export function toDirectUri(uri: string): string {
  if (!uri.includes("neon.tech")) return uri;
  try {
    const url = new URL(uri);
    const [first, ...rest] = url.hostname.split(".");
    if (first.endsWith("-pooler")) {
      url.hostname = [first.slice(0, -"-pooler".length), ...rest].join(".");
    }
    return url.toString();
  } catch {
    return uri;
  }
}

export async function runDrizzleMigrations(
  connectionString: string,
  migrationsFolder: string,
  opts: RunOptions = {}
): Promise<{ enumConflicts: boolean }> {
  const isNeon = connectionString.includes("neon.tech");

  let pool: {
    query: (s: string) => Promise<{ rows: { hash: string }[] }>;
    end: () => Promise<void>;
  };
  // Dedicated connection for the advisory lock (see migration-lock.ts).
  let lockClient: LockClient & {
    connect: () => Promise<void>;
    end: () => Promise<void>;
    on: (event: "error", listener: (err: Error) => void) => void;
  };
  const lockUri = toDirectUri(connectionString);
  let db: unknown;
  let migrate: (db: never, o: { migrationsFolder: string }) => Promise<void>;

  if (isNeon) {
    const { Pool, neonConfig } = await import("@neondatabase/serverless");
    if (!neonConfig.webSocketConstructor) {
      const ws = (await import("ws")).default;
      neonConfig.webSocketConstructor = ws as unknown as typeof WebSocket;
    }
    pool = new Pool({ connectionString }) as unknown as typeof pool;
    const { Client } = await import("@neondatabase/serverless");
    lockClient = new Client({ connectionString: lockUri }) as unknown as typeof lockClient;
    db = (await import("drizzle-orm/neon-serverless")).drizzle(pool as never);
    migrate = (await import("drizzle-orm/neon-serverless/migrator")).migrate as typeof migrate;
  } else {
    const pg = await import("pg");
    pool = new pg.default.Pool({ connectionString }) as unknown as typeof pool;
    lockClient = new pg.default.Client({ connectionString: lockUri }) as unknown as typeof lockClient;
    db = (await import("drizzle-orm/node-postgres")).drizzle(pool as never);
    migrate = (await import("drizzle-orm/node-postgres/migrator")).migrate as typeof migrate;
  }

  let enumConflicts = false;
  // The lock connection sits idle while the migration runs on the pool. If it
  // drops (compute restart, 57P01), a Client with no listener emits an
  // unhandled 'error' and takes the process down. Log it instead: Postgres has
  // released the lock, so a concurrent runner may now overlap, and
  // migrateOneTenant's re-check after a failure is what absorbs that.
  lockClient.on("error", (err) => {
    console.error("[migrations] lost the migration lock connection:", err.message);
  });
  try {
    await lockClient.connect();
    await withMigrationLock(lockClient, async () => {
      // Pre-SQL statements are compatibility shims for EXISTING databases
      // (e.g. adding an enum value the migrations assume). On a fresh database
      // the target object doesn't exist yet — the migrations themselves create
      // it — so "does not exist" is as ignorable as "already exists".
      for (const statement of opts.preSql ?? []) {
        await pool.query(statement).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes("already exists") && !msg.includes("does not exist")) throw err;
        });
      }

      try {
        await migrate(db as never, { migrationsFolder });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const cause = err instanceof Error && "cause" in err ? String((err as { cause?: unknown }).cause) : "";
        const full = msg + cause;
        if (opts.tolerateExistingTypes && full.includes("already exists") && full.includes("type")) {
          console.warn("Migration completed with existing type notices (safe to ignore)");
          enumConflicts = true;
        } else {
          throw err;
        }
      }

      if (opts.verify && !enumConflicts) {
        const { verifyMigrations } = await import("./verify-migrations");
        await verifyMigrations((sql) => pool.query(sql), migrationsFolder);
      }
    });
  } finally {
    await lockClient.end().catch(() => {});
    await pool.end();
  }
  return { enumConflicts };
}
