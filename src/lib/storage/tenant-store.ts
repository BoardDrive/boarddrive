// The S3 client loads only when a store is actually built (tenantStore), not
// when a route merely asks whether hosted storage is configured: a static
// import made every such route load @aws-sdk/client-s3 on a cold start.
import type { S3Store } from "./providers/neon-s3";
import { s3ObjectAlreadyGone } from "./providers/s3-errors";
import { getHostedStorageConfig, hasHostedStorage } from "./tenant-storage-config";
import {
  HostedStorageUnavailableError,
  MissingTenantError,
  type StoredFileRef,
} from "./types";

/**
 * The hosted store for one district — a bucket in its own Neon project.
 *
 * District files have exactly one hosted backend. There is no fallback to the
 * platform-wide Vercel Blob store (that now holds only platform help videos):
 * a district with no bucket on record has no hosted storage, and every call
 * here throws HostedStorageUnavailableError, which routes answer with the same
 * 503 as before and the UI shows as "use Google Drive".
 */
export type HostedStore = S3Store;

// Mirrors the tenant pool cache in src/lib/db/tenant-db.ts: bounded, and
// insertion order doubles as LRU order (delete+set on access).
const MAX_CACHED_STORES = 50;

interface StoreEntry {
  store: HostedStore;
  /** Rebuild the client if the stored settings change (e.g. a rotated secret). */
  fingerprint: string;
}

const storeCache = new Map<string, StoreEntry>();

export async function tenantStore(tenantId: string): Promise<HostedStore> {
  if (!tenantId) throw new MissingTenantError();
  const config = await getHostedStorageConfig(tenantId);
  if (!config) throw new HostedStorageUnavailableError();

  const fingerprint = [config.endpoint, config.bucket, config.accessKeyId, config.secretAccessKey].join("\n");
  const cached = storeCache.get(tenantId);
  if (cached && cached.fingerprint === fingerprint) {
    storeCache.delete(tenantId);
    storeCache.set(tenantId, cached);
    return cached.store;
  }

  const { createS3Store } = await import("./providers/neon-s3");
  const store = createS3Store(config);
  storeCache.delete(tenantId);
  storeCache.set(tenantId, { store, fingerprint });
  if (storeCache.size > MAX_CACHED_STORES) {
    storeCache.delete(storeCache.keys().next().value as string);
  }
  return store;
}

/**
 * The store holding an existing hosted row's bytes.
 *
 * Only `neon` rows are readable. A row written to Vercel Blob before district
 * files moved answers "not available" rather than being read from a store
 * district files no longer use — no real district has such rows.
 */
export async function storeForRef(
  ref: Extract<StoredFileRef, { kind: "hosted" }>,
  tenantId: string
): Promise<HostedStore> {
  if (ref.provider !== "neon") {
    throw new HostedStorageUnavailableError(
      `This file is stored in "${ref.provider}", which district files no longer use`
    );
  }
  return tenantStore(tenantId);
}

/** Whether this district can store hosted files at all. */
export async function tenantHostedStorageAvailable(tenantId: string): Promise<boolean> {
  if (!tenantId) return false;
  if (await hasHostedStorage(tenantId)) return true;
  // A district's own copy sets up the Neon integration's storage on first
  // need (no-op elsewhere). Imported lazily: that module imports this one.
  const { autoAttachIntegrationStorage } = await import("./attach-hosted-storage");
  return autoAttachIntegrationStorage(tenantId);
}

/** Drop a district's cached client (after deleting the district or its storage). */
export function evictTenantStore(tenantId: string): void {
  storeCache.delete(tenantId);
}

/** True when an error means the object is already gone (safe to clear DB columns). */
export function hostedObjectAlreadyGone(err: unknown): boolean {
  return s3ObjectAlreadyGone(err);
}
