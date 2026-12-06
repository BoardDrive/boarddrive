import { desc } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { tenantJournalHash } from "@/lib/db/provision-tenant";

/**
 * The district list on /platform/tenants, shared by the page (rendered on the
 * server, so the list arrives with the document) and GET /api/admin/tenants
 * (which the page still calls to refresh after a migration). One control-DB
 * query; nothing here opens a tenant database. Callers check the role first.
 *
 * Timestamps are ISO strings so the page receives exactly what the JSON API
 * returns, whichever of the two it came from.
 */
export async function listPlatformTenants() {
  const rows = await getControlDb()
    .select({
      id: tenants.id,
      slug: tenants.slug,
      name: tenants.name,
      status: tenants.status,
      plan: tenants.plan,
      // Which co-op price list this district buys through, so the platform
      // Billing page can show and change it without a second round trip.
      pricingGroupId: tenants.pricingGroupId,
      neonProjectId: tenants.neonProjectId,
      schemaHash: tenants.schemaHash,
      lastMigratedAt: tenants.lastMigratedAt,
      lastMigrationError: tenants.lastMigrationError,
      createdAt: tenants.createdAt,
      updatedAt: tenants.updatedAt,
    })
    .from(tenants)
    .orderBy(desc(tenants.createdAt));

  // This deployment's tenant journal hash, so the page can flag a district
  // whose schemaHash lags it even when no error was recorded (a fleet run that
  // never finished records nothing). Null if the journal can't be read.
  let currentSchemaHash: string | null = null;
  try {
    currentSchemaHash = tenantJournalHash();
  } catch (err) {
    console.error("[platform/tenant-list] cannot read tenant journal:", err);
  }

  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    data: rows.map((r) => ({
      ...r,
      lastMigratedAt: iso(r.lastMigratedAt),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    currentSchemaHash,
  };
}

export type PlatformTenantList = Awaited<ReturnType<typeof listPlatformTenants>>;
