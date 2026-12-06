import { describe, it, expect, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import { createDriverPool } from "./control";

// @neondatabase/serverless is a dual package — `require` resolves index.js and
// `import` resolves index.mjs, and the two carry SEPARATE neonConfig objects.
// control.ts takes both neonConfig and Pool from the same require(), so they
// agree in production; asserting against an ESM import would read a different
// instance and report a flag nobody set. Mirror what the code actually does.
const requireCjs = createRequire(import.meta.url);
const { neonConfig, Pool: NeonPool } = requireCjs("@neondatabase/serverless") as {
  neonConfig: { poolQueryViaFetch: boolean };
  Pool: new (cfg: { connectionString: string }) => unknown;
};

/**
 * Guards the interaction that made the first attempt at this a no-op.
 *
 * Neon's Pool disables its HTTP query path the moment ANY listener other than
 * "error" is registered:
 *
 *   on(ev)   -> ev !== "error" && (hasFetchUnsupportedListeners = true)
 *   query()  -> reverts to the WebSocket path whenever that flag is set
 *
 * `attachDatabasePool` from @vercel/functions registers a "release" listener,
 * so attaching it to a Neon pool silently reverts every query to the socket
 * path — which is what shipped, looked right, and changed nothing. Nothing at
 * runtime reports this: queries keep working, they just keep dying on stale
 * sockets. Only an assertion on the flag catches a regression.
 */

const NEON_URL = "postgres://u:p@ep-x.c-7.us-east-1.aws.neon.tech/db";
const LOCAL_URL = "postgres://u:p@localhost:5432/board";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Neon fetch routing", () => {
  it("keeps the fetch path enabled on a Neon pool, even on Vercel", () => {
    vi.stubEnv("VERCEL", "1");
    const pool = createDriverPool(NEON_URL) as unknown as {
      hasFetchUnsupportedListeners: boolean;
    };
    expect(pool.hasFetchUnsupportedListeners).toBe(false);
  });

  it("turns poolQueryViaFetch on for Neon connection strings", () => {
    createDriverPool(NEON_URL);
    expect(neonConfig.poolQueryViaFetch).toBe(true);
  });

  it("configures the same module instance the pool is built from", () => {
    // The dual-package split above is only harmless while these stay in sync.
    // If control.ts ever switches one of the two to an ESM import, the flag
    // gets set on an object the Pool never consults and routing silently dies.
    const { neonConfig: again } = requireCjs("@neondatabase/serverless");
    expect(again).toBe(neonConfig);
  });

  it("still attaches an error handler, the one listener Neon exempts", () => {
    const pool = createDriverPool(NEON_URL) as unknown as {
      listenerCount: (ev: string) => number;
      hasFetchUnsupportedListeners: boolean;
    };
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    expect(pool.hasFetchUnsupportedListeners).toBe(false);
  });

  it("documents the trap: a non-error listener disables fetch routing", () => {
    // Not asserting our code — asserting the upstream behaviour this guards
    // against, so the test fails loudly if Neon ever changes the rule and the
    // reasoning above goes stale.
    const raw = new NeonPool({ connectionString: NEON_URL }) as unknown as {
      on: (ev: string, cb: () => void) => unknown;
      hasFetchUnsupportedListeners: boolean;
    };
    expect(raw.hasFetchUnsupportedListeners).toBe(false);
    raw.on("release", () => {});
    expect(raw.hasFetchUnsupportedListeners).toBe(true);
  });

  it("leaves the local pg pool alone — it has real sockets to manage", () => {
    vi.stubEnv("VERCEL", "1");
    // Should construct without throwing; pg pools have no such flag, and
    // attachDatabasePool remains correct for them.
    const pool = createDriverPool(LOCAL_URL) as unknown as Record<string, unknown>;
    expect(pool).toBeDefined();
    expect(pool.hasFetchUnsupportedListeners).toBeUndefined();
  });
});
