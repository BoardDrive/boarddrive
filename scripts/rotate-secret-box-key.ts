/**
 * Re-encrypt every control-DB secret from TENANT_DB_CRED_KEY_OLD to
 * TENANT_DB_CRED_KEY.
 *
 * The logic lives in src/lib/db/rotate-secret-box.ts, shared with the
 * platform-admin route (POST /api/admin/secret-box/rotate). Prefer the route
 * for a routine rotation: it runs inside the deployed app, so the keys and the
 * control-DB URL stay in the hosting environment instead of coming down to a
 * laptop's shell history. This CLI is the break-glass path — it still works
 * when the app will not boot.
 *
 * Rotating this key is otherwise destructive, not merely disruptive. Tenant
 * connection strings can be re-fetched from the Neon API
 * (scripts/refresh-tenant-uris.ts), but a district's Drive service account key
 * has no external source of truth: rotateTenantServiceAccountKey() must read
 * the existing key to mint its replacement and delete the old one from GCP, so
 * once the key that encrypted it is gone, so is it.
 *
 * ── Procedure (no downtime) ─────────────────────────────────────────────
 *
 *   1. Set TENANT_DB_CRED_KEY_OLD = the current key
 *      Set TENANT_DB_CRED_KEY     = the new key
 *   2. Deploy. Reads accept either key (src/lib/db/secret-box.ts), so nothing
 *      breaks while both are live.
 *   3. npx tsx scripts/rotate-secret-box-key.ts --dry-run   (then for real)
 *   4. npx tsx scripts/rotate-secret-box-key.ts --verify
 *   5. Remove TENANT_DB_CRED_KEY_OLD and deploy again.
 *
 * Step 5 is safe only once step 4 reports nothing left on the old key.
 *
 * Safe to re-run. A value already under the new key is left alone, so an
 * interrupted run resumes and a finished one is a no-op.
 *
 * Usage:
 *   npx tsx scripts/rotate-secret-box-key.ts [--tenant=slug] [--dry-run] [--verify]
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import {
  rotateControlSecrets,
  type RotationMode,
} from "../src/lib/db/rotate-secret-box";

const tenantSlug = process.argv
  .find((a) => a.startsWith("--tenant="))
  ?.slice("--tenant=".length);

const mode: RotationMode = process.argv.includes("--verify")
  ? "verify"
  : process.argv.includes("--dry-run")
    ? "dry-run"
    : "apply";

async function main() {
  const report = await rotateControlSecrets({ mode, tenantSlug });
  const pending = mode !== "apply";

  for (const t of report.tenants) {
    const parts: string[] = [];
    if (t.rotated) parts.push(`${t.rotated} ${pending ? "to rotate" : "rotated"}`);
    if (t.already) parts.push(`${t.already} already on the new key`);
    if (t.orphaned) parts.push(`${t.orphaned} UNREADABLE`);
    console.log(`[${t.slug}] ${parts.length ? parts.join(", ") : "no secrets stored"}`);
  }

  console.log(
    `\n${report.totals.rotated} secret(s) ${pending ? "would be " : ""}re-encrypted; ` +
      `${report.totals.already} already on the new key.`
  );

  if (report.totals.orphaned > 0) {
    // Loud on purpose. These decrypt under neither key, so removing
    // TENANT_DB_CRED_KEY_OLD now would strand them permanently.
    console.error(
      `\n${report.totals.orphaned} secret(s) across ${report.orphanedTenants.length} tenant(s) ` +
        `could not be read with either key: ${report.orphanedTenants.join(", ")}\n` +
        "Do NOT remove TENANT_DB_CRED_KEY_OLD yet. These were encrypted under a\n" +
        "third key. Recover connection strings with scripts/refresh-tenant-uris.ts;\n" +
        "a Drive service account key with no readable copy must be re-minted and\n" +
        "re-shared by the district."
    );
    process.exitCode = 1;
    return;
  }

  if (mode === "verify") {
    console.log(
      report.safeToRetireOldKey
        ? "\nVerified: nothing left on the old key. Safe to remove TENANT_DB_CRED_KEY_OLD."
        : "\nNOT safe to remove TENANT_DB_CRED_KEY_OLD yet — run without --verify first."
    );
  } else if (mode === "dry-run") {
    console.log("\nRe-run without --dry-run to apply.");
  } else if (report.totals.rotated > 0) {
    console.log(
      "\nDone. Remove TENANT_DB_CRED_KEY_OLD and redeploy to retire the old key.\n" +
        "Confirm first with: npx tsx scripts/rotate-secret-box-key.ts --verify"
    );
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
