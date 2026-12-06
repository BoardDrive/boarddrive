/**
 * Give existing districts their hosted file storage — a bucket in each
 * district's own Neon project.
 *
 * New districts get storage at creation (createTenant → provisionHostedStorage).
 * This covers districts created before that existed, and is the retry path for
 * one whose storage step needs redoing. It creates EMPTY storage only: no files
 * are copied from anywhere.
 *
 * Idempotent: a district that already has storage on record is left alone, and
 * an existing bucket is reused rather than recreated. A district whose Neon
 * region offers no object storage is reported and skipped — it stays Drive-only.
 * A local tenant (no Neon project) gets the LOCAL_STORAGE_* store, if set.
 *
 * Needs NEON_API_KEY (for Neon districts) and network access to
 * console.neon.tech and the districts' *.storage.*.neon.tech endpoints.
 *
 * Usage: npx tsx scripts/provision-tenant-storage.ts [--tenant=slug] [--dry-run]
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { getControlDb } from "../src/lib/db/control";
import { tenants } from "../src/lib/db/control-schema";
import { getDefaultBranchId } from "../src/lib/neon/api";
import {
  getBranchStorage,
  localStorageConfigFromEnv,
  provisionTenantStorage,
} from "../src/lib/neon/storage";
import { hasHostedStorage, setHostedStorage } from "../src/lib/storage/tenant-storage-config";

const onlySlug = process.argv
  .find((a) => a.startsWith("--tenant="))
  ?.slice("--tenant=".length);
const dryRun = process.argv.includes("--dry-run");

async function main() {
  const rows = await getControlDb().select().from(tenants);
  let provisioned = 0;

  for (const tenant of rows) {
    if (onlySlug && tenant.slug !== onlySlug) continue;

    try {
      if (await hasHostedStorage(tenant.id)) {
        console.log(`${tenant.slug}: already has hosted storage — skipping`);
        continue;
      }

      if (!tenant.neonProjectId) {
        const local = localStorageConfigFromEnv();
        if (!local) {
          console.log(`${tenant.slug}: local tenant and no LOCAL_STORAGE_* set — skipping`);
          continue;
        }
        if (dryRun) {
          console.log(`${tenant.slug}: would use local store ${local.endpoint}`);
          continue;
        }
        await setHostedStorage(tenant.id, local);
        console.log(`${tenant.slug}: using local store ${local.endpoint}`);
        provisioned++;
        continue;
      }

      const branchId = await getDefaultBranchId(tenant.neonProjectId);
      if (!branchId) {
        console.error(`${tenant.slug}: no default branch on project ${tenant.neonProjectId}`);
        process.exitCode = 1;
        continue;
      }

      if (dryRun) {
        const state = await getBranchStorage(tenant.neonProjectId, branchId);
        console.log(
          state.available
            ? `${tenant.slug}: would create storage at ${state.endpoint}`
            : `${tenant.slug}: storage unavailable (${state.reason})`
        );
        continue;
      }

      const config = await provisionTenantStorage(tenant.neonProjectId, branchId);
      if (!config) {
        console.log(`${tenant.slug}: region has no Neon object storage — stays Drive-only`);
        continue;
      }
      await setHostedStorage(tenant.id, config);
      console.log(`${tenant.slug}: storage ready at ${config.endpoint}`);
      provisioned++;
    } catch (err) {
      console.error(`${tenant.slug}: failed —`, err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  }

  console.log(`\n${provisioned} district(s) ${dryRun ? "checked" : "given hosted storage"}.`);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
