import { sql } from "drizzle-orm";
import { getControlDb } from "./control";
import { platformSettings } from "./control-schema";

/**
 * A short lease on "I am migrating the fleet", so one instance does it while
 * the rest of a cold-start burst stands down.
 *
 * It is a convenience on top of the per-database advisory lock, not the safety
 * property: if a lease expires mid-run (or a clock is wrong) a second runner
 * simply queues behind the lock on each database. What the lease buys is that
 * the other instances do not each load every tenant's credentials, open
 * connections to all of them and wait.
 *
 * Expiry is judged by the control database's clock, never an instance's, and
 * a crashed holder's lease lapses by itself.
 */

export const FLEET_LEASE_KEY = "tenantFleetMigrationLease";
export const FLEET_LEASE_TTL_MS = 10 * 60_000;

export interface LeaseStore {
  /**
   * True only when this owner now holds the lease. Atomic. `takeover` takes it
   * even from a live holder — see withFleetLease.
   */
  tryAcquire(owner: string, ttlMs: number, takeover?: boolean): Promise<boolean>;
  /** Drop the lease if (and only if) this owner still holds it. */
  release(owner: string): Promise<void>;
}

export type LeaseResult<T> = { acquired: true; value: T } | { acquired: false };

/**
 * `takeover` is for a platform admin pressing "Run migrations": a holder that
 * was frozen or recycled mid-run (seen on Vercel, 2026-10-27) otherwise blocks
 * every run for the full TTL while doing nothing. Taking over a lease that is
 * genuinely live is safe for the reason above — the two runs queue on each
 * database's advisory lock — and the old holder's release cannot drop ours,
 * since release checks the owner.
 */
export async function withFleetLease<T>(
  store: LeaseStore,
  owner: string,
  fn: () => Promise<T>,
  ttlMs: number = FLEET_LEASE_TTL_MS,
  takeover = false
): Promise<LeaseResult<T>> {
  if (!(await store.tryAcquire(owner, ttlMs, takeover))) return { acquired: false };
  try {
    return { acquired: true, value: await fn() };
  } finally {
    await store.release(owner).catch((err) => {
      // It lapses on its own; a failed release only delays the next run.
      console.warn("[migrate-fleet] could not release the fleet lease:", err);
    });
  }
}

/** The lease value is JSON `{"owner":…,"expiresAt":…}` in platform_settings. */
const LEASE_EXPIRED = sql`CASE WHEN ${platformSettings.value} ~ '^\\{'
  THEN (${platformSettings.value}::jsonb->>'expiresAt')::timestamptz < now()
  ELSE true END`;

export function controlLeaseStore(): LeaseStore {
  return {
    async tryAcquire(owner, ttlMs, takeover = false) {
      const value = sql<string>`json_build_object('owner', ${owner}::text,
        'expiresAt', now() + ${ttlMs} * interval '1 millisecond')::text`;
      const rows = await getControlDb()
        .insert(platformSettings)
        .values({ key: FLEET_LEASE_KEY, value })
        .onConflictDoUpdate({
          target: platformSettings.key,
          set: { value, updatedAt: sql`now()` },
          setWhere: takeover ? sql`true` : LEASE_EXPIRED,
        })
        .returning({ key: platformSettings.key });
      return rows.length > 0;
    },
    async release(owner) {
      await getControlDb().execute(sql`DELETE FROM platform_settings
        WHERE key = ${FLEET_LEASE_KEY}
          AND CASE WHEN value ~ '^\\{' THEN value::jsonb->>'owner' = ${owner} ELSE false END`);
    },
  };
}
