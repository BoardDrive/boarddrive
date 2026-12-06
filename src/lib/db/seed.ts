/**
 * Dev seed script (database-per-tenant).
 *
 * Provisions the default tenant's database (local pg sibling DB or a Neon
 * project when NEON_API_KEY is set), registers it in the control DB, runs the
 * tenant migrations, then seeds defaults, a Default template, a SUPERUSER
 * account (credentials printed to the console), and a couple of example
 * meetings. Idempotent: exits early if the default tenant already exists.
 *
 * Run with: npm run db:seed  (npx tsx src/lib/db/seed.ts)
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getControlDb } from "./control";
import { tenants } from "./control-schema";
import { users } from "./schema";
import { getTenantDb, closeAllTenantPools } from "./tenant-db";
import {
  provisionHostedStorage,
  provisionTenantDatabase,
  migrateTenantDatabase,
  seedTenantDefaults,
  tenantJournalHash, DEFAULT_AGENDA_SECTIONS } from "./provision-tenant";
import { encryptSecret } from "./secret-box";
import { buildHostedStorageRecord } from "@/lib/storage/tenant-storage-config";
import { seedExampleMeetings } from "./seed-example-meetings";
import { seedDefaultTemplate } from "@/lib/templates";
import { clearTenantCache } from "@/lib/tenant";


async function seed() {
  const slug = process.env.DEFAULT_TENANT_SLUG ?? "board";
  const name = process.env.TENANT_NAME ?? "BoardDrive";
  const controlDb = getControlDb();

  const existing = await controlDb.query.tenants.findFirst({
    where: eq(tenants.slug, slug),
  });
  if (existing) {
    console.log(`Tenant "${slug}" already exists (${existing.id}) — nothing to seed.`);
    return;
  }

  console.log(`Provisioning tenant database for "${slug}"...`);
  const provisioned = await provisionTenantDatabase(slug);

  console.log("Running tenant migrations...");
  await migrateTenantDatabase(provisioned.directUri);

  const hostedStorage = await provisionHostedStorage(provisioned);
  console.log(
    hostedStorage
      ? `Hosted storage: ${hostedStorage.endpoint} (bucket "${hostedStorage.bucket}")`
      : "Hosted storage: none (set LOCAL_STORAGE_* for local uploads, or use Google Drive)"
  );

  const [tenant] = await controlDb
    .insert(tenants)
    .values({
      slug,
      name,
      plan: "PRO",
      neonProjectId: provisioned.neonProjectId,
      connectionStringEncrypted: encryptSecret(provisioned.directUri),
      hostedStorage: hostedStorage ? buildHostedStorageRecord(hostedStorage) : null,
      schemaHash: tenantJournalHash(),
      lastMigratedAt: new Date(),
    })
    .returning();
  clearTenantCache();
  console.log(`Tenant registered: ${tenant.id} (${tenant.slug})`);

  const db = await getTenantDb(tenant.id);

  await seedTenantDefaults(db, name);
  await seedDefaultTemplate(db, DEFAULT_AGENDA_SECTIONS);
  console.log("Tenant defaults + Default template seeded");

  // Dev SUPERUSER with a generated password (printed below).
  const email = process.env.SEED_ADMIN_EMAIL ?? "superuser@example.com";
  const password = randomBytes(9).toString("base64url");
  const [superuser] = await db
    .insert(users)
    .values({
      email: email.toLowerCase(),
      name: "Superuser",
      role: "SUPERUSER",
      passwordHash: await bcrypt.hash(password, 12),
    })
    .returning();
  console.log("SUPERUSER created — sign in with:");
  console.log(`  email:    ${superuser.email}`);
  console.log(`  password: ${password}`);

  await seedExampleMeetings(db, {
    userId: superuser.id,
    sectionTitles: DEFAULT_AGENDA_SECTIONS,
  });
  console.log("Example meetings seeded");

  console.log("Seed complete!");
}

seed()
  .then(async () => {
    await closeAllTenantPools();
    process.exit(0);
  })
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
