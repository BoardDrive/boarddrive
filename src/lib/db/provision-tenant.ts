import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import { createNeonProject, getDefaultBranchId, neonApiConfigured } from "@/lib/neon/api";
import { provisionStorageFromIntegrationEnv, localStorageConfigFromEnv, provisionTenantStorage } from "@/lib/neon/storage";
import type { HostedStorageConfig } from "@/lib/storage/tenant-storage-config";
import { createDriverPool, createDrizzle } from "./control";
import type { TenantDatabase } from "./tenant-db";
import * as schema from "./schema";
import { settings, users } from "./schema";
import { PLATFORM_ADMIN_USER_ID, PLATFORM_ADMIN_SHADOW_EMAIL } from "@/lib/platform-admin";
import { SLUG_RE, MAX_TENANT_SLUG_LENGTH } from "@/lib/auth-tenant";
import { singleNeonProjectMode, singleProjectStorageTarget, unpooledControlUrl } from "./single-project";

/**
 * Tenant database provisioning — shared by the admin create-tenant route, the
 * one-time data-migration script, and local dev.
 *
 * Production (NEON_API_KEY set): each tenant gets its own Neon project.
 * Local dev / self-hosted pg (no NEON_API_KEY, non-Neon control URL): the
 * tenant database is `CREATE DATABASE "bd_tenant_<slug>"` on the same
 * Postgres server as the control DB — same code path, same migrations.
 * Single-Neon-project mode (NEON_SINGLE_PROJECT=true, src/lib/db/single-project.ts):
 * the same sibling database, inside the control DB's own Neon project.
 */

export interface ProvisionedTenantDb {
  neonProjectId: string | null;
  /** The project's default branch — where its hosted-storage bucket lives. */
  neonBranchId: string | null;
  /** Direct (non-pooled) connection URI — store encrypted, use for migrations. */
  directUri: string;
}

export async function provisionTenantDatabase(slug: string): Promise<ProvisionedTenantDb> {
  // Defense-in-depth: the slug reaches a CREATE DATABASE statement below. The
  // admin route normalizes slugs, but seed.ts takes DEFAULT_TENANT_SLUG from
  // env and the data-migration script reads slugs from the legacy DB.
  if (!SLUG_RE.test(slug)) {
    throw new Error(`Invalid tenant slug for provisioning: ${JSON.stringify(slug)}`);
  }
  // Length matters here and nowhere else: the CREATE DATABASE below builds a
  // Postgres identifier, and Postgres TRUNCATES identifiers past 63 bytes
  // rather than erroring. Two districts with a long shared prefix would then
  // resolve to one physical database — silent cross-tenant data mixing, the
  // exact failure this architecture exists to prevent.
  if (slug.length > MAX_TENANT_SLUG_LENGTH) {
    throw new Error(
      `Tenant slug is too long for provisioning (${slug.length} > ${MAX_TENANT_SLUG_LENGTH}): ` +
        JSON.stringify(slug)
    );
  }
  // Checked before the Neon API: in this mode a key may be set (for storage),
  // and it must never be used to create a project.
  if (singleNeonProjectMode()) {
    return createSiblingDatabase(unpooledControlUrl(), slug);
  }

  if (neonApiConfigured()) {
    const { projectId, connectionUri, branchId } = await createNeonProject(`bd-${slug}`);
    return { neonProjectId: projectId, neonBranchId: branchId, directUri: connectionUri };
  }

  const controlUrl = process.env.DATABASE_URL || "postgresql://localhost:5432/boardagenda";
  if (controlUrl.includes("neon.tech")) {
    throw new Error(
      "NEON_API_KEY is not set but the control DB is on Neon — cannot provision " +
        "tenant databases. Set NEON_API_KEY (org API key) to create tenant projects."
    );
  }

  return createSiblingDatabase(controlUrl, slug);
}

/**
 * `CREATE DATABASE "bd_tenant_<slug>"` on the control DB's server. Never
 * records a Neon project id: none was created, and in single-project mode the
 * project also holds the control database.
 */
async function createSiblingDatabase(controlUrl: string, slug: string): Promise<ProvisionedTenantDb> {
  const dbName = `bd_tenant_${slug.replace(/-/g, "_")}`;
  const pool = createDriverPool(controlUrl, { max: 1 });
  try {
    await pool.query(`CREATE DATABASE "${dbName}"`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("already exists")) throw err;
  } finally {
    await pool.end();
  }
  const url = new URL(controlUrl);
  url.pathname = `/${dbName}`;
  return { neonProjectId: null, neonBranchId: null, directUri: url.toString() };
}

/**
 * Hosted file storage for a freshly provisioned district: a bucket in its own
 * Neon project (see src/lib/neon/storage.ts), or — for a local tenant with no
 * Neon project — the S3-compatible store named by LOCAL_STORAGE_* env, if any.
 *
 * Null means "no hosted storage", a supported state: a Neon region without
 * object storage, or a local tenant with none configured. Such a district uses
 * Google Drive. Any other failure throws, so the caller deletes the project
 * rather than registering a district whose storage silently isn't there.
 *
 * Separate from provisionTenantDatabase on purpose: only the two paths that
 * create a working district (createTenant and the dev seed) call it, and each
 * writes the result in the same INSERT as the registry row.
 */
export async function provisionHostedStorage(
  provisioned: ProvisionedTenantDb
): Promise<HostedStorageConfig | null> {
  if (!provisioned.neonProjectId) {
    if (singleNeonProjectMode()) {
      // Neon's Vercel integration already put a storage credential on the
      // project (AWS_*): use it, so a fresh install needs no Neon API key.
      try {
        const fromIntegration = await provisionStorageFromIntegrationEnv();
        if (fromIntegration) return fromIntegration;
      } catch (err) {
        console.error("[provision-tenant] storage from the Neon integration's credential failed; trying the API key:", err);
      }
      const target = await singleProjectStorageTarget();
      if (target) {
        // Non-fatal here, unlike a Neon-project district: whether a
        // Vercel-managed Neon account gets object storage is not something
        // this deployment controls, and a district without hosted storage is
        // a supported state. Storage can be added later from Settings.
        try {
          return await provisionTenantStorage(target.projectId, target.branchId);
        } catch (err) {
          console.error("[provision-tenant] single-project storage provisioning failed; continuing without:", err);
          return null;
        }
      }
    }
    return localStorageConfigFromEnv();
  }
  const branchId =
    provisioned.neonBranchId ?? (await getDefaultBranchId(provisioned.neonProjectId));
  if (!branchId) {
    throw new Error(
      `No default branch found for Neon project ${provisioned.neonProjectId}; cannot provision hosted storage`
    );
  }
  return provisionTenantStorage(provisioned.neonProjectId, branchId);
}

function resolveTenantMigrationsFolder(): string {
  // In Next's standalone bundle the cwd is /var/task; locally it's the project
  // root. Fall back through candidate paths so it works in both environments.
  const candidates = [
    path.join(process.cwd(), "drizzle/tenant"),
    path.join(__dirname, "../../drizzle/tenant"),
    path.join(__dirname, "../../../drizzle/tenant"),
    path.join(__dirname, "../../../../drizzle/tenant"),
  ];
  const folder = candidates.find((p) => fs.existsSync(p));
  if (!folder) throw new Error("Tenant migrations folder (drizzle/tenant) not found");
  return folder;
}

/**
 * Run the tenant-schema migrations against a tenant database. Always use the
 * DIRECT (non-pooled) URI — Neon's pgbouncer endpoints don't support
 * everything migrations need.
 */
export async function migrateTenantDatabase(directUri: string): Promise<void> {
  const { runDrizzleMigrations } = await import("./run-drizzle-migrations");
  await runDrizzleMigrations(directUri, resolveTenantMigrationsFolder());
}

/**
 * Open a one-off Drizzle handle directly against a tenant database by URI,
 * bypassing the registry — used for seeding a freshly provisioned database
 * before its control-DB row exists (getTenantDb() can't resolve a tenant
 * that isn't registered yet). Not cached; closed when `fn` settles.
 */
export async function withSeedConnection<T>(
  directUri: string,
  fn: (db: TenantDatabase) => Promise<T>
): Promise<T> {
  const pool = createDriverPool(directUri, { max: 1 });
  const db = createDrizzle(pool, schema, directUri.includes("neon.tech")) as TenantDatabase;
  try {
    return await fn(db);
  } finally {
    await pool.end();
  }
}

/** SHA256 of the tenant migration journal — recorded per tenant after each
 * successful migrate and compared fleet-wide to skip no-op boots. */
// A deployment's journal never changes, so production reads and hashes it once
// per instance. Development keeps reading it: `db:generate:tenant` rewrites it
// under a running dev server.
let journalHashMemo: string | undefined;

export function tenantJournalHash(): string {
  if (journalHashMemo) return journalHashMemo;
  const journalPath = path.join(resolveTenantMigrationsFolder(), "meta/_journal.json");
  const content = fs.readFileSync(journalPath, "utf8");
  const hash = createHash("sha256").update(content).digest("hex");
  if (process.env.NODE_ENV === "production") journalHashMemo = hash;
  return hash;
}

/** The newest entry's `when` in the tenant migration journal. Unlike the hash
 * it is ordered, which is what lets two live deployments tell whose journal
 * is newer (see migrate-fleet.ts). */
export function tenantJournalLatestWhen(): number {
  const journalPath = path.join(resolveTenantMigrationsFolder(), "meta/_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
    entries: { when: number }[];
  };
  return Math.max(0, ...journal.entries.map((e) => e.when));
}

/** Section titles every new tenant's "Default" template starts with —
 * single source for the admin create-tenant route and the dev seed. */
export const DEFAULT_AGENDA_SECTIONS = [
  "Call to Order",
  "Pledge of Allegiance",
  "Reports",
  "Consent Agenda",
  "Discussion Items",
  "Action Items",
  "Adjourn",
];

/**
 * Seed a freshly migrated tenant database with its defaults: the district
 * name setting, plus the platform admin's shadow user row (FK target for
 * createdBy-style columns when the env-only platform admin writes here;
 * api-auth.ts lazily backfills it for tenants that predate this seeding).
 */
export async function seedTenantDefaults(db: TenantDatabase, districtName: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key: "districtName", value: districtName })
    .onConflictDoNothing();
  await db
    .insert(settings)
    .values({ key: "fileWritesTo", value: "hosted" })
    .onConflictDoNothing();
  await db
    .insert(users)
    .values({
      id: PLATFORM_ADMIN_USER_ID,
      email: PLATFORM_ADMIN_SHADOW_EMAIL,
      name: "Platform Admin",
      role: "SUPERUSER",
    })
    .onConflictDoNothing();
}

/**
 * New-district defaults for the "Meeting Tools Availability" panel
 * (admin/settings/meeting-tools).
 *
 * The split is AI, not plan. Running a meeting — moving an agenda to review,
 * taking minutes, exporting them, tallying motions — is what a board does, so
 * those ship ON: they are all DEFAULT-floor, spend no provider budget, and a
 * district that has to discover them in Settings before it can take minutes
 * reads as a product missing its middle. Anything that calls a model ships OFF
 * and waits to be asked for, because it costs money and because sending
 * district content to a provider should never begin by default.
 *
 * The deliberate exceptions on the AI side:
 *   helpAssistantEnabled      — CORE-floor and bounded, so it works on the
 *                               FREE tier every signup lands on.
 *   FREE's trial tools        — aiMeetingFeedbackEnabled, showGenerateNarrative
 *                               (Minute Maker) and aiMinutesReviewEnabled. Each
 *                               is PRO-floored with `freeOnReleasedMeeting`, so on
 *                               FREE it works on the district's released meeting
 *                               and shows a Pro badge everywhere else. On means
 *                               shown, not running: each sends nothing until a
 *                               superuser asks it to (a recording to transcribe,
 *                               a review to run). docs/addon-pricing.md §5.
 *
 * Called from createTenant(), so it covers BOTH the admin create-tenant route
 * and public signup. db:seed and the legacy-import script seed via
 * seedTenantDefaults() alone and keep each flag's registry default instead.
 */
export const NEW_DISTRICT_TOOLS_CONFIG: Record<string, string> = {
  // Running a meeting — no model calls, no plan floor above DEFAULT.
  showMoveToReview: "true",
  showMotionTracking: "true",

  // AI, on deliberately — see the exceptions above.
  helpAssistantEnabled: "true",
  aiMeetingFeedbackEnabled: "true", // AI Quality Review (FREE trial)
  showGenerateNarrative: "true", // AI Minute Maker (FREE trial)
  aiMinutesReviewEnabled: "true", // AI Minutes Review (FREE trial)

  // AI, off until asked for.
  showSummary: "false", // Meeting summary PDF
  aiPodcastEnabled: "false",
  aiItemSummaryEnabled: "false",
  // Off until a superuser turns it on in Settings → Library. Indexing a manual
  // spends embedding budget, so it should never start without an explicit yes.
  libraryEnabled: "false",
};

export async function seedDefaultToolsConfig(db: TenantDatabase): Promise<void> {
  await db
    .insert(settings)
    .values(Object.entries(NEW_DISTRICT_TOOLS_CONFIG).map(([key, value]) => ({ key, value })))
    .onConflictDoNothing();
}
