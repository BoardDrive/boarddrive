import type { drizzle as drizzleType } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";
import { createDriverPool, createDrizzle } from "./control";
import { decryptSecret } from "./secret-box";
import { getTenantBySlug, getTenantById, getTenantContext, type Tenant } from "@/lib/tenant";

/**
 * Per-tenant database access (database-per-tenant architecture).
 *
 * Every tenant's data lives in its own database (a Neon project in prod, a
 * local Postgres database in dev). This module resolves a tenant to its
 * connection string via the control-DB registry and hands out a cached
 * Drizzle handle backed by a small per-tenant pool.
 *
 * Usage:
 *   const db = await getTenantDb();            // request context (headers)
 *   const db = await getTenantDb(tenantId);    // cron / scripts / workflows
 *   const db = await getTenantDb(slug);        // auth (login knows the slug)
 */

export type TenantDatabase = ReturnType<typeof drizzleType<typeof schema>>;

// Runtime pools are small and capped: many tenants × few connections each.
// Short idle timeout for the same reason as DB_POOL_CONFIG — a connection held
// across a function freeze or a Neon compute suspend is usually dead on reuse.
const TENANT_POOL_CONFIG = {
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 10_000,
  max: 3,
};
const MAX_CACHED_POOLS = 50;

interface PoolEntry {
  db: TenantDatabase;
  pool: ReturnType<typeof createDriverPool>;
}

// Insertion order doubles as LRU order (delete+set on access).
const poolCache = new Map<string, PoolEntry>();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rewrite a Neon direct endpoint host to its pooled (pgbouncer) endpoint:
 * ep-xxx.region.aws.neon.tech → ep-xxx-pooler.region.aws.neon.tech.
 * Non-Neon URIs (local dev) pass through unchanged. The direct URI is
 * reserved for migrations (Neon's pooled endpoints don't support all
 * session-level features migrations may need).
 */
export function toPoolerUri(uri: string): string {
  if (!uri.includes("neon.tech")) return uri;
  try {
    const url = new URL(uri);
    const [first, ...rest] = url.hostname.split(".");
    if (!first.endsWith("-pooler")) {
      url.hostname = [`${first}-pooler`, ...rest].join(".");
    }
    return url.toString();
  } catch {
    return uri;
  }
}

/** Decrypt a tenant registry row's connection string (direct, non-pooled). */
export function getTenantConnectionUri(tenant: Tenant): string {
  if (!tenant.connectionStringEncrypted) {
    throw new Error(
      `Tenant ${tenant.slug} has no stored connection string — has it been provisioned?`
    );
  }
  return decryptSecret(tenant.connectionStringEncrypted);
}

async function resolveTenant(tenantRef?: string): Promise<Tenant> {
  if (tenantRef) {
    const tenant = UUID_RE.test(tenantRef)
      ? await getTenantById(tenantRef)
      : await getTenantBySlug(tenantRef);
    if (!tenant) throw new Error(`Unknown tenant: ${tenantRef}`);
    return tenant;
  }
  const ctx = await getTenantContext();
  if (!ctx.id) {
    throw new Error(
      "No tenant context — refusing to open a tenant database. " +
        "Ensure the request is routed through /{slug}/... so x-tenant-id is set, " +
        "or pass an explicit tenant id/slug to getTenantDb()."
    );
  }
  const tenant = await getTenantById(ctx.id);
  if (!tenant) throw new Error(`Unknown tenant: ${ctx.id}`);
  return tenant;
}

/**
 * Get a Drizzle handle for a tenant's database. With no argument, the tenant
 * is resolved from request headers; cron jobs, scripts, auth, and durable
 * workflow steps must pass an explicit tenant id or slug.
 */
export async function getTenantDb(tenantRef?: string): Promise<TenantDatabase> {
  const tenant = await resolveTenant(tenantRef);
  if (tenant.status === "SUSPENDED") {
    throw new Error(`Tenant suspended: ${tenant.slug}`);
  }

  const cached = poolCache.get(tenant.id);
  if (cached) {
    // Refresh LRU recency.
    poolCache.delete(tenant.id);
    poolCache.set(tenant.id, cached);
    return cached.db;
  }

  const uri = toPoolerUri(getTenantConnectionUri(tenant));
  const pool = createDriverPool(uri, TENANT_POOL_CONFIG, "tenant");
  const db = createDrizzle(pool, schema, uri.includes("neon.tech")) as TenantDatabase;

  poolCache.set(tenant.id, { db, pool });
  if (poolCache.size > MAX_CACHED_POOLS) {
    const oldestId = poolCache.keys().next().value as string;
    const oldest = poolCache.get(oldestId)!;
    poolCache.delete(oldestId);
    oldest.pool.end().catch((err: Error) =>
      console.error("[tenant-db] error closing evicted pool:", err.message)
    );
  }
  return db;
}

/**
 * Drop a tenant's cached pool (call after suspending/deleting a tenant or
 * rotating its credentials so the next request reconnects fresh).
 */
export async function evictTenantPool(tenantId: string): Promise<void> {
  const entry = poolCache.get(tenantId);
  if (!entry) return;
  poolCache.delete(tenantId);
  await entry.pool.end().catch((err: Error) =>
    console.error("[tenant-db] error closing evicted pool:", err.message)
  );
}

/** Close every cached tenant pool (scripts/tests teardown). */
export async function closeAllTenantPools(): Promise<void> {
  const entries = [...poolCache.values()];
  poolCache.clear();
  await Promise.allSettled(entries.map((e) => e.pool.end()));
}
