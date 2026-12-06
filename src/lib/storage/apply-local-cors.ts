/**
 * Put the CORS rule on the LOCAL_STORAGE_* bucket. Run by the container
 * entrypoint (docker/entrypoint.sh) on every start; idempotent.
 *
 * Browsers upload straight to a presigned URL on the bucket, so the bucket must
 * answer the preflight. Neon-provisioned districts get this at provisioning
 * (applyBucketCors in src/lib/neon/storage.ts); a bucket named by env is
 * created by the operator, so nothing applied it. Non-fatal for the entrypoint:
 * a store that refuses PutBucketCors may already have its rule set by hand.
 */
import { applyBucketCors, localStorageConfigFromEnv } from "@/lib/neon/storage";

async function main() {
  const config = localStorageConfigFromEnv();
  if (!config) {
    console.log("[storage-cors] no LOCAL_STORAGE_* configured — nothing to do");
    return;
  }
  await applyBucketCors(config);
  console.log(`[storage-cors] CORS applied to bucket "${config.bucket}"`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[storage-cors] failed:", err);
    process.exit(1);
  }
);
