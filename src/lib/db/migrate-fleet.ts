import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getControlDb } from "./control";
import { isTransientConnectionError } from "./transient-errors";
import { tenants, platformSettings } from "./control-schema";
import { getTenantConnectionUri } from "./tenant-db";
import { controlLeaseStore, withFleetLease, FLEET_LEASE_TTL_MS } from "./fleet-lease";
import {
  migrateTenantDatabase,
  tenantJournalHash,
  tenantJournalLatestWhen,
} from "./provision-tenant";

/**
 * Fleet migrator: bring every active tenant database up to the current tenant
 * schema. Runs at instrumentation boot, gated on a fleet-wide journal stamp in
 * platform_settings so every cold start except the first after a deploy is a
 * single SELECT no-op.
 *
 * Per-tenant outcomes are recorded on the registry row (schemaHash /
 * lastMigratedAt / lastMigrationError) and surfaced in /platform/tenants.
 * Failures never crash boot — a tenant that fails to migrate keeps its error
 * recorded and can be retried from the admin UI.
 */

/**
 * The fleet stamp is `<newest journal when>:<journal hash>`. The hash says
 * whether the fleet matches this deployment's journal; the `when` says whose
 * journal is newer when it doesn't. That second half exists because two
 * production deployments can serve traffic at once (Vercel keeps the previous
 * one alive for clients still holding its assets). With a bare hash, each one
 * read the other's stamp as "fleet out of date", re-ran the fleet and wrote
 * its own stamp back, so their cold starts took turns undoing each other —
 * seen in production on 2026-10-14. Now an older deployment leaves a newer
 * stamp alone, and the stamp only ever moves forward (see upsertFleetStamp).
 *
 * New key rather than a new format under the old one: a deployment from
 * before this change compares the old key's value by equality, and would
 * overwrite a combined stamp with a bare hash on every boot.
 */
const FLEET_STAMP_KEY = "tenantSchemaFleet";
const CONCURRENCY = 4;

type FleetGate = "current" | "newer-deployed" | "migrate";

/** Decide what a boot does given the stored stamp and this deployment's journal. */
export function fleetGate(stored: string | undefined, when: number, hash: string): FleetGate {
  if (stored === `${when}:${hash}`) return "current";
  const storedWhen = Number(stored?.match(/^(\d+):/)?.[1] ?? 0);
  // Strictly newer only: an equal `when` with a different hash is a journal
  // edited in place, which this deployment should still apply.
  if (storedWhen > when) return "newer-deployed";
  return "migrate";
}

/**
 * What a call did. `in-progress` means another instance holds the fleet lease
 * (see fleet-lease.ts); the caller should not treat it as a failure.
 */
export type FleetMigrationResult = "current" | "newer-deployed" | "in-progress" | "done" | "failed";

/**
 * `force` skips the stamp gate (re-checks every tenant); `takeover` takes the
 * fleet lease even from a live holder (see withFleetLease). Both are for the
 * platform admin's "Run migrations" — never for boot or build.
 */
export async function migrateTenantFleet(opts?: {
  force?: boolean;
  takeover?: boolean;
}): Promise<FleetMigrationResult> {
  const db = getControlDb();

  let journalHash: string;
  let journalWhen: number;
  try {
    journalHash = tenantJournalHash();
    journalWhen = tenantJournalLatestWhen();
  } catch (err) {
    console.error("[migrate-fleet] cannot read tenant journal:", err);
    return "failed";
  }

  const gateOpen = async (): Promise<FleetGate> => {
    const fleetRow = await db.query.platformSettings.findFirst({
      where: eq(platformSettings.key, FLEET_STAMP_KEY),
    });
    return fleetGate(fleetRow?.value ?? undefined, journalWhen, journalHash);
  };

  if (!opts?.force) {
    // "newer-deployed": a newer deployment already migrated the fleet past
    // this journal, and its migrations are a superset of ours.
    const gate = await gateOpen();
    if (gate !== "migrate") return gate;
  }

  // One instance migrates; a cold-start burst stands down. The per-database
  // advisory lock keeps even a lapsed lease from becoming two concurrent runs.
  const leased = await withFleetLease(controlLeaseStore(), randomUUID(), async () => {
    // Another instance may have finished between our gate check and the lease.
    if (!opts?.force) {
      const gate = await gateOpen();
      if (gate !== "migrate") return gate;
    }
    return runFleetMigration(journalWhen, journalHash);
  }, FLEET_LEASE_TTL_MS, opts?.takeover ?? false);
  if (!leased.acquired) {
    console.log("[migrate-fleet] another instance is migrating the fleet — standing down.");
    return "in-progress";
  }
  return leased.value;
}

/**
 * Run the fleet migrator, and if another instance holds the lease, wait for it
 * and ask again — until the outcome is something other than `in-progress` or
 * `maxWaitMs` has passed. For the build step, which must not finish (and let
 * the deployment go live) while a run it cannot see may still be stuck: a
 * holder that was frozen mid-run leaves a lease that only lapses with its TTL,
 * and the next call after that takes it over and runs the fleet itself.
 */
export async function migrateTenantFleetWaiting(
  run: () => Promise<FleetMigrationResult> = () => migrateTenantFleet(),
  opts: { maxWaitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<FleetMigrationResult> {
  const maxWaitMs = opts.maxWaitMs ?? FLEET_LEASE_TTL_MS + 60_000;
  const pollMs = opts.pollMs ?? 15_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  for (;;) {
    const outcome = await run();
    if (outcome !== "in-progress" || waited >= maxWaitMs) return outcome;
    await sleep(pollMs);
    waited += pollMs;
  }
}

async function runFleetMigration(journalWhen: number, journalHash: string): Promise<FleetMigrationResult> {
  const db = getControlDb();
  const allTenants = await db.query.tenants.findMany({
    where: eq(tenants.status, "ACTIVE"),
  });
  const provisioned = allTenants.filter((t) => t.connectionStringEncrypted);
  if (provisioned.length === 0) {
    // Nothing to migrate yet — still record the stamp so boots stay cheap.
    await upsertFleetStamp(journalWhen, journalHash);
    return "done";
  }

  console.log(`[migrate-fleet] migrating ${provisioned.length} tenant database(s)...`);
  let failures = 0;

  // Simple bounded-concurrency worker pool.
  const queue = [...provisioned];
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const tenant = queue.shift();
      if (!tenant) return;
      const ok = await migrateOneTenant(tenant.id, tenant.slug, journalHash);
      if (!ok) failures++;
    }
  });
  await Promise.all(workers);

  if (failures === 0) {
    await upsertFleetStamp(journalWhen, journalHash);
    console.log("[migrate-fleet] fleet up to date.");
    return "done";
  }
  console.error(
    `[migrate-fleet] ${failures} tenant(s) failed to migrate — fleet stamp NOT advanced; ` +
      "see lastMigrationError in /platform/tenants and retry from the admin UI."
  );
  return "failed";
}

/** Migrate a single tenant database and record the outcome on its registry row. */
export async function migrateOneTenant(
  tenantId: string,
  slug: string,
  journalHash?: string
): Promise<boolean> {
  const db = getControlDb();
  const hash = journalHash ?? tenantJournalHash();

  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, tenantId) });
  if (!tenant?.connectionStringEncrypted) {
    console.error(`[migrate-fleet] tenant ${slug} has no connection string — skipping`);
    return false;
  }
  if (tenant.schemaHash === hash) {
    // Already current. schemaHash is written only on success, so an error
    // still recorded here is from an older attempt — clear it, or a retry
    // reports success while the platform page keeps showing the failure.
    if (tenant.lastMigrationError) {
      await db.update(tenants).set({ lastMigrationError: null }).where(eq(tenants.id, tenantId));
    }
    return true;
  }

  try {
    const directUri = getTenantConnectionUri(tenant);
    await retryTransient(() => migrateTenantDatabase(directUri), slug);
    await db
      .update(tenants)
      .set({ schemaHash: hash, lastMigratedAt: new Date(), lastMigrationError: null })
      .where(eq(tenants.id, tenantId));
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[migrate-fleet] tenant ${slug} failed:`, message);
    // The failure may be a race we lost: another runner can have finished this
    // very database while we were failing on it. Recording our error then would
    // pin a stale failure on a current tenant, and /platform/tenants would keep
    // showing it.
    const latest = await db.query.tenants
      .findFirst({ where: eq(tenants.id, tenantId) })
      .catch(() => undefined);
    if (latest?.schemaHash === hash) {
      console.log(`[migrate-fleet] tenant ${slug} was migrated by another runner — not recording the error.`);
      return true;
    }
    await db
      .update(tenants)
      .set({ lastMigrationError: sanitizeError(message) })
      .where(eq(tenants.id, tenantId))
      .catch(() => {});
    return false;
  }
}

/** Connection-level failures worth one more attempt. Never SQL errors. */
export function isTransientMigrationError(err: unknown): boolean {
  const parts: string[] = [];
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    const o = e as { message?: unknown; code?: unknown; cause?: unknown };
    parts.push(String(o.code ?? ""), String(o.message ?? e));
    e = o.cause;
  }
  const text = parts.join(" ");
  // The shared list (control.ts) carries the message shapes seen in production;
  // these add the SQLSTATEs a migration connection reports. 57P01 admin_shutdown,
  // 08006 connection_failure, 08001/08004 cannot connect. A lock timeout is not
  // here: retrying it only doubles the wait behind a migration that is running.
  return isTransientConnectionError(text) || /ECONNREFUSED|EPIPE|57P01|08006|08001|08004/.test(text);
}

/** One retry after a pause, for transient connection errors only. */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  label: string,
  delayMs = 2000
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientMigrationError(err)) throw err;
    console.warn(`[migrate-fleet] tenant ${label}: transient error, retrying once:`, err instanceof Error ? err.message : err);
    await new Promise((r) => setTimeout(r, delayMs));
    return fn();
  }
}

/**
 * lastMigrationError is stored in the control DB and surfaced in the
 * /platform/tenants UI — strip anything credential-shaped before persisting.
 */
function sanitizeError(message: string): string {
  return message
    .replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, "$1[redacted]@")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer [redacted]")
    .slice(0, 2000);
}

/**
 * Write the stamp unless the stored one is from a newer journal. The check is
 * in the statement rather than a read beforehand, so an older deployment that
 * passed the gate just before a newer one finished still cannot move it back.
 */
async function upsertFleetStamp(when: number, hash: string): Promise<void> {
  const db = getControlDb();
  const value = `${when}:${hash}`;
  await db
    .insert(platformSettings)
    .values({ key: FLEET_STAMP_KEY, value })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: { value, updatedAt: sql`now()` },
      setWhere: sql`CASE WHEN ${platformSettings.value} ~ '^[0-9]+:'
        THEN split_part(${platformSettings.value}, ':', 1)::bigint <= ${when}
        ELSE true END`,
    });
}
