/**
 * Provision a district — the one place a tenant is created.
 *
 * Factored out of POST /api/admin/tenants so self-serve signup runs the SAME
 * chain rather than a copy of it. Two provisioning paths that drift is exactly
 * how a half-built district appears: one adds a step, the other doesn't, and
 * the registry ends up with a row pointing at a database that was never
 * migrated.
 *
 * The ordering below is load-bearing and must not be rearranged:
 *
 *     provision → migrate → seed → hosted storage → registry row LAST
 *
 * so a failure partway never leaves a registry row pointing at a half-built
 * database — a row that exists is a district that works. The orphaned Neon
 * project is deleted on the error path.
 *
 * Everything auth-related stays in the callers. This function does not decide
 * who may create a district; it decides what a district IS.
 */
import { users } from "@/lib/db/schema";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { settings } from "@/lib/db/schema";
import { seedExampleMeetings } from "@/lib/db/seed-example-meetings";
import { seedDefaultTemplate } from "@/lib/templates";
import {
  DEFAULT_AGENDA_SECTIONS,
  migrateTenantDatabase,
  provisionHostedStorage,
  provisionTenantDatabase,
  seedDefaultToolsConfig,
  seedTenantDefaults,
  tenantJournalHash,
  withSeedConnection,
} from "@/lib/db/provision-tenant";
import { provisionTenantServiceAccount } from "@/lib/google/tenant-service-account-provisioning";
import { encryptSecret } from "@/lib/db/secret-box";
import { buildHostedStorageRecord } from "@/lib/storage/tenant-storage-config";
import { deleteNeonProject } from "@/lib/neon/api";
import { clearTenantCache } from "@/lib/tenant";
import type { Plan, Tenant } from "@/lib/tenant";
import { tenantStatusEnum } from "@/lib/db/control-schema";
import { singleNeonProjectMode } from "@/lib/db/single-project";

type TenantStatus = (typeof tenantStatusEnum.enumValues)[number];

export interface CreateTenantOptions {
  name: string;
  /** Already normalized and checked for availability by the caller. */
  slug: string;
  plan: Plan;
  status: TenantStatus;
  /** Becomes the district's first SUPERUSER. */
  adminEmail?: string | null;
  adminName?: string | null;
  /**
   * Seed the sample agenda. Off for self-serve signup: that flow creates the
   * district's own first meeting from the date they chose, and on FREE — one
   * meeting at a time — an example would put a brand-new district at its own
   * cap before anyone signed in.
   */
  seedExamples?: boolean;
  /**
   * Give the district its own GCP service account for Drive. Off for plans
   * that cannot connect a Drive at all: GCP's default ceiling is 100 service
   * accounts per project, and drive-by signups that can never use one would
   * exhaust that quota and start breaking provisioning for paying districts.
   */
  provisionServiceAccount?: boolean;
  /** Extra rows for the tenant's `settings` table, seeded before first use. */
  extraSettings?: Record<string, string>;
}

export type CreateTenantResult =
  | { ok: true; tenant: Tenant }
  | { ok: false; error: string; isConfigError: boolean };

export async function createTenant(options: CreateTenantOptions): Promise<CreateTenantResult> {
  const {
    name,
    slug,
    plan,
    status,
    adminEmail,
    adminName,
    seedExamples = true,
    provisionServiceAccount = true,
    extraSettings,
  } = options;

  const controlDb = getControlDb();

  // One district per project in single-project mode (src/lib/db/single-project.ts):
  // a second would share the first's bucket and restore point.
  if (singleNeonProjectMode()) {
    const existing = await controlDb.query.tenants.findFirst({ columns: { id: true } });
    if (existing) {
      return {
        ok: false,
        error:
          "This installation already has its district. Single-project mode (NEON_SINGLE_PROJECT) " +
          "holds exactly one district.",
        isConfigError: true,
      };
    }
  }

  let provisioned: Awaited<ReturnType<typeof provisionTenantDatabase>> | null = null;

  try {
    provisioned = await provisionTenantDatabase(slug);
    await migrateTenantDatabase(provisioned.directUri);

    // Seeding runs over a direct connection rather than getTenantDb(), since
    // no registry row exists yet for it to resolve.
    await withSeedConnection(provisioned.directUri, async (tenantDb) => {
      await seedTenantDefaults(tenantDb, name);
      await seedDefaultTemplate(tenantDb, DEFAULT_AGENDA_SECTIONS);
      await seedDefaultToolsConfig(tenantDb);

      if (extraSettings && Object.keys(extraSettings).length > 0) {
        await tenantDb
          .insert(settings)
          .values(Object.entries(extraSettings).map(([key, value]) => ({ key, value })))
          .onConflictDoNothing();
      }

      if (adminEmail && adminEmail.trim() !== "") {
        const email = adminEmail.trim().toLowerCase();
        await tenantDb
          .insert(users)
          .values({
            email,
            name: adminName?.trim() || email.split("@")[0],
            role: "SUPERUSER",
          })
          .onConflictDoNothing();
      }

      if (seedExamples) {
        try {
          await seedExampleMeetings(tenantDb, { sectionTitles: DEFAULT_AGENDA_SECTIONS });
        } catch (err) {
          console.error("[create-tenant] failed to seed example meetings:", err);
        }
      }
    });

    // Before the registry row, like every other step: a district that exists
    // is one whose storage is either ready or known to be absent.
    const hostedStorage = await provisionHostedStorage(provisioned);

    const [tenant] = await controlDb
      .insert(tenants)
      .values({
        name,
        slug,
        plan,
        status,
        neonProjectId: provisioned.neonProjectId,
        connectionStringEncrypted: encryptSecret(provisioned.directUri),
        hostedStorage: hostedStorage ? buildHostedStorageRecord(hostedStorage) : null,
        schemaHash: tenantJournalHash(),
        lastMigratedAt: new Date(),
      })
      .returning();

    clearTenantCache();

    // Best-effort, and deliberately after the registry insert: the district is
    // already fully provisioned and usable at this point, so a failure here
    // must not roll any of it back. A deployment that hasn't granted the
    // platform account Service Account Creator just keeps this district on the
    // shared platform account, exactly as before this existed.
    if (provisionServiceAccount) {
      try {
        await provisionTenantServiceAccount(tenant.id, slug);
      } catch (err) {
        console.error("[create-tenant] failed to provision a dedicated Drive service account:", err);
      }
    }

    return { ok: true, tenant };
  } catch (err) {
    console.error("[create-tenant] tenant provisioning failed:", err);
    if (provisioned?.neonProjectId) {
      await deleteNeonProject(provisioned.neonProjectId).catch((cleanupErr) =>
        console.error("[create-tenant] cleanup failed:", cleanupErr)
      );
    }
    // Operator-configuration errors carry actionable, secret-free guidance
    // (e.g. "NEON_ORG_ID points at a Vercel-managed organization...").
    const message = err instanceof Error ? err.message : "";
    const isConfigError =
      message.includes("Vercel-managed organization") || message.includes("NEON_API_KEY is not set");
    return {
      ok: false,
      error: isConfigError ? message : "Tenant provisioning failed. No tenant was created.",
      isConfigError,
    };
  }
}
