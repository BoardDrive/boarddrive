import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

/**
 * Build-time tenant fleet migration — `npm run build` runs this right after
 * migrate-control.ts and before `next build`.
 *
 * This is the path that guarantees a deploy's tenant migrations are applied:
 * on Vercel the build completes before the deployment serves a request, the
 * same reason control migrations run here. The boot-time run in
 * instrumentation.ts is a fallback only. It was the sole path until
 * 2026-10-27, when an instance took the fleet lease after a deploy that added
 * `meetings.motions_in_notes`, was frozen once its request finished, and never
 * migrated anything — every meeting query selects that column, so a district
 * answered "Meeting not found" until it was added by hand.
 *
 * Same gate and lease as boot: when the fleet is current this is one SELECT,
 * and an older build (a redeploy of an old commit) leaves a newer journal's
 * stamp alone.
 *
 * Exit codes: a tenant that fails to migrate fails the build, as a failed
 * control migration does — the deployment it would produce selects columns
 * that district does not have. The error is on the tenant row in
 * /platform/tenants with a Retry button; a district that cannot be fixed can
 * be suspended, since only ACTIVE tenants are migrated.
 */
async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (!process.env.TENANT_DB_CRED_KEY) {
    // Without it every tenant would "fail" on decryption and have that
    // recorded as its migration error.
    //
    // A Vercel production build must not skip: this is the only thing that
    // migrates the fleet there (instrumentation.ts no longer runs a boot-time
    // fallback on Vercel), so skipping would ship a deployment that selects
    // columns the districts do not have. Elsewhere boot still runs the fleet.
    if (process.env.VERCEL_ENV === "production") {
      console.error(
        "[migrate-fleet] TENANT_DB_CRED_KEY is not set on a Vercel production build — refusing to deploy without migrating the tenant fleet."
      );
      return 1;
    }
    console.warn("[migrate-fleet] TENANT_DB_CRED_KEY is not set — skipping the build-time tenant migration.");
    return 0;
  }

  const { migrateTenantFleetWaiting } = await import("./migrate-fleet");
  const outcome = await migrateTenantFleetWaiting();
  console.log(`[migrate-fleet] build-time tenant migration: ${outcome}`);
  if (outcome === "failed") {
    console.error(
      "[migrate-fleet] one or more districts failed to migrate — see lastMigrationError in /platform/tenants."
    );
    return 1;
  }
  if (outcome === "in-progress") {
    console.error("[migrate-fleet] another run held the fleet lease for the whole wait — not deploying past it.");
    return 1;
  }
  return 0;
}

main()
  .then(async (code) => {
    const { closeAllTenantPools } = await import("./tenant-db");
    await closeAllTenantPools().catch(() => {});
    process.exit(code);
  })
  .catch((err) => {
    console.error("[migrate-fleet] build-time tenant migration failed:", err);
    process.exit(1);
  });
