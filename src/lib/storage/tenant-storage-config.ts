import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { decryptSecret, encryptSecret } from "@/lib/db/secret-box";
import { clearTenantCache, getTenantById } from "@/lib/tenant";

/**
 * A district's hosted file storage: a bucket in its own Neon project.
 *
 * **This is the only module that may touch `tenants.hosted_storage`.** Same
 * reasoning as src/lib/google/tenant-service-account.ts: this is tenant-scoped
 * secret material in a SHARED table, so every read and write takes an explicit
 * tenant id and goes through here.
 *
 * The bucket lives in the same Neon project as the district's database, on the
 * default branch, so a snapshot restore brings rows and files back together.
 * The S3 secret is secret-box encrypted at rest and leaves this module in
 * plaintext only to build an S3 client. Rotation of TENANT_DB_CRED_KEY covers it
 * (src/lib/db/rotate-secret-box.ts walks this column).
 */

/** Shape stored in the column. Versioned so a later change can migrate it. */
interface StoredHostedStorage {
  version: 1;
  /** S3 endpoint exactly as Neon reported it — never constructed locally. */
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  /**
   * Neon branch the bucket and credential are anchored to, so the credential
   * can be revoked. Null for a local S3-compatible store (dev only).
   */
  branchId: string | null;
  accessKeyId: string;
  /** secret-box ciphertext of the S3 secret access key. Never log this. */
  secretEncrypted: string;
  addedAt: string;
}

/** Everything needed to build an S3 client. Never let this reach a client. */
export interface HostedStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  branchId: string | null;
  accessKeyId: string;
  secretAccessKey: string;
}

function parseStored(value: unknown): StoredHostedStorage | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<StoredHostedStorage>;
  if (
    v.version !== 1 ||
    typeof v.endpoint !== "string" ||
    typeof v.region !== "string" ||
    typeof v.bucket !== "string" ||
    typeof v.accessKeyId !== "string" ||
    typeof v.secretEncrypted !== "string"
  ) {
    return null;
  }
  return {
    version: 1,
    endpoint: v.endpoint,
    region: v.region,
    bucket: v.bucket,
    forcePathStyle: v.forcePathStyle !== false,
    branchId: typeof v.branchId === "string" ? v.branchId : null,
    accessKeyId: v.accessKeyId,
    secretEncrypted: v.secretEncrypted,
    addedAt: typeof v.addedAt === "string" ? v.addedAt : "",
  };
}

/**
 * Build the value to store, encrypting the secret. Exported so provisioning can
 * write it in the same INSERT as the registry row, rather than as a second write
 * that could be lost between the two.
 */
export function buildHostedStorageRecord(config: HostedStorageConfig): StoredHostedStorage {
  return {
    version: 1,
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.bucket,
    forcePathStyle: config.forcePathStyle,
    branchId: config.branchId,
    accessKeyId: config.accessKeyId,
    secretEncrypted: encryptSecret(config.secretAccessKey),
    addedAt: new Date().toISOString(),
  };
}

/**
 * This district's storage settings with the secret decrypted, or null when the
 * district has no hosted storage. Reads through the 60s tenant registry cache,
 * so it costs no extra round trip on the request path.
 */
export async function getHostedStorageConfig(
  tenantId: string
): Promise<HostedStorageConfig | null> {
  const tenant = await getTenantById(tenantId);
  if (!tenant?.hostedStorage) return null;
  const stored = parseStored(tenant.hostedStorage);
  if (!stored) {
    console.error(`[tenant-storage-config] tenant ${tenantId} has an unreadable hosted_storage value`);
    return null;
  }
  return {
    endpoint: stored.endpoint,
    region: stored.region,
    bucket: stored.bucket,
    forcePathStyle: stored.forcePathStyle,
    branchId: stored.branchId,
    accessKeyId: stored.accessKeyId,
    secretAccessKey: decryptSecret(stored.secretEncrypted),
  };
}

/** Whether this district has hosted storage, without decrypting anything. */
export async function hasHostedStorage(tenantId: string): Promise<boolean> {
  const tenant = await getTenantById(tenantId);
  return parseStored(tenant?.hostedStorage) !== null;
}

/** Record storage for an existing district (the backfill script's path). */
export async function setHostedStorage(
  tenantId: string,
  config: HostedStorageConfig
): Promise<void> {
  await getControlDb()
    .update(tenants)
    .set({ hostedStorage: buildHostedStorageRecord(config), updatedAt: new Date() })
    .where(eq(tenants.id, tenantId));
  clearTenantCache();
}
