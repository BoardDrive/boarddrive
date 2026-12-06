import type { drizzle as drizzleType } from "drizzle-orm/neon-serverless";
import * as controlSchema from "./control-schema";
import { DB_POOL_CONFIG } from "@/lib/constants";
import { isTransientConnectionError } from "./transient-errors";
import { timeFirstQueries } from "@/lib/cold-start";

/**
 * Control database (DATABASE_URL — the Vercel-integrated Neon project).
 * Holds the tenant registry and platform settings only; all tenant data lives
 * in per-tenant databases reached via getTenantDb() (./tenant-db.ts).
 */

export type ControlDatabase = ReturnType<typeof createControlDb>;

let controlDb: ControlDatabase | undefined;

/**
 * Retry a dropped connection ONCE, and only for reads.
 *
 * Deliberately limited to statements beginning with SELECT. A connection error
 * usually means the query never reached Postgres, but "usually" is not good
 * enough for a write: if the statement did commit and only the response was
 * lost, replaying it would insert the row twice. Reads have no such hazard, and
 * reads are what page loads are made of — the production errors were on
 * /archive and the meeting pages.
 *
 * Writes still surface the error to the caller, same as before.
 */
export function installTransientRetry(pool: {
  query: (...args: unknown[]) => Promise<unknown>;
}): void {
  const original = pool.query.bind(pool);
  pool.query = async (...args: unknown[]) => {
    try {
      return await original(...args);
    } catch (err) {
      const sqlText = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
      const isRead = typeof sqlText === "string" && /^\s*select\b/i.test(sqlText);
      if (!isRead || !isTransientConnectionError(err)) throw err;
      console.warn(
        "[db] transient connection error on a read, retrying once:",
        err instanceof Error ? err.message : err
      );
      return await original(...args);
    }
  };
}

export function createDriverPool(
  connectionString: string,
  poolConfig: Record<string, unknown> = DB_POOL_CONFIG,
  /** Names the pool in the cold-start timing log (src/lib/cold-start.ts). */
  coldStartLabel?: string
) {
  const isNeon = connectionString.includes("neon.tech");
  /* eslint-disable @typescript-eslint/no-require-imports */
  if (isNeon) {
    // Node scripts and self-hosted servers have no global WebSocket — the
    // neon driver needs one wired up explicitly (Vercel's runtimes provide
    // it). Without this, every connection fails with "All attempts to open
    // a WebSocket ... failed".
    const { neonConfig } = require("@neondatabase/serverless");
    if (!neonConfig.webSocketConstructor && typeof WebSocket === "undefined") {
      neonConfig.webSocketConstructor = require("ws");
    }
    // Route plain pool.query() over Neon's HTTP endpoint instead of the
    // WebSocket. A WebSocket is a long-lived socket, and this app is
    // serverless on both ends of it: Vercel freezes the function between
    // requests, and Neon suspends the compute after five minutes idle
    // (confirmed on ep-cool-sky-a1b2c3d4 — suspended 5m21s after last
    // activity). A socket opened before either event is dead by the time the
    // next request reuses it, which surfaced as `read ECONNRESET` and
    // `Connection terminated unexpectedly` in production.
    //
    // HTTP is stateless, so there is no socket to go stale and no handshake
    // to repeat per cold start. This does NOT cover transactions or anything
    // that goes through pool.connect() — those still need a real session over
    // the WebSocket — so the retry wrapper below still earns its place.
    neonConfig.poolQueryViaFetch = true;
  }
  const { Pool } = isNeon
    ? require("@neondatabase/serverless")
    : require("pg");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const pool = new Pool({ connectionString, ...poolConfig });
  pool.on("error", (err: Error) => {
    console.error("[control-db] unexpected pool error:", err);
  });
  installTransientRetry(pool);
  if (coldStartLabel) timeFirstQueries(pool, coldStartLabel);
  // attachDatabasePool is for POOLS THAT HOLD SOCKETS, which on Vercel means
  // the local `pg` driver only. It must NOT be applied to a Neon pool, because
  // the two mitigations are mutually exclusive:
  //
  //   NeonPool.on(ev)   -> ev !== "error" && (hasFetchUnsupportedListeners = true)
  //   NeonPool.query()  -> falls back to the WebSocket path whenever that flag is set
  //
  // attachDatabasePool registers a "release" listener, so attaching it silently
  // and permanently disables poolQueryViaFetch for that pool. That is exactly
  // what happened when the fetch routing was first added here: it looked
  // correct, changed nothing, and the connection-timeout errors continued.
  // "error" is the one event Neon exempts, which is why the handler above is safe.
  //
  // Skipping it costs little on Neon. With plain queries going over HTTP the
  // pool holds no sockets for them. Transactions are the exception: they take
  // pool.connect() over the WebSocket (the agenda writes under
  // src/app/api/meetings/** and src/lib/help/rewards.ts), so keep them few and
  // short.
  if (process.env.VERCEL && !isNeon) {
    // Fluid Compute suspends function instances between requests; without
    // this, idle pool clients stay checked out across suspensions and pin
    // connections against the small per-tenant budgets (max 3). Vercel's
    // hook releases idle clients before suspend.
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { attachDatabasePool } = require("@vercel/functions");
      attachDatabasePool(pool);
    } catch (err) {
      console.warn(
        "[db] attachDatabasePool unavailable — idle clients may persist across suspends:",
        err instanceof Error ? err.message : err
      );
    }
  }
  return pool as { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; end: () => Promise<void>; on: (ev: string, cb: (err: Error) => void) => void };
}

// Both drizzle-orm/neon-serverless and drizzle-orm/node-postgres accept a Pool
// and return a compatible Drizzle instance, so we can use the same type.
export function createDrizzle<TSchema extends Record<string, unknown>>(
  pool: ReturnType<typeof createDriverPool>,
  schema: TSchema,
  isNeon: boolean
) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { drizzle } = isNeon
    ? require("drizzle-orm/neon-serverless")
    : require("drizzle-orm/node-postgres");
  /* eslint-enable @typescript-eslint/no-require-imports */
  return (drizzle as typeof drizzleType)(pool as never, { schema }) as ReturnType<
    typeof drizzleType<TSchema>
  >;
}

function createControlDb() {
  const connectionString =
    process.env.DATABASE_URL || "postgresql://localhost:5432/boardagenda";
  const pool = createDriverPool(connectionString, DB_POOL_CONFIG, "control");
  return createDrizzle(pool, controlSchema, connectionString.includes("neon.tech"));
}

/** Lazy singleton for the control DB (tenant registry + platform settings). */
export function getControlDb(): ControlDatabase {
  if (!controlDb) controlDb = createControlDb();
  return controlDb;
}
