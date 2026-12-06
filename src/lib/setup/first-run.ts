/**
 * First-run setup of a self-hosted install: create the one district and its
 * first superuser, with a password, from a web page.
 *
 * A fresh install has a control database and no district, and the platform
 * admin has nowhere to sign in (the platform login is the obscure
 * PLATFORM_LOGIN_PATH, which a self-hoster has no reason to set). So /setup is
 * public while no district exists and closed the moment one does. The person
 * filling it in proves they are the installer with the platform admin password
 * they typed into the host's environment variables.
 */
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { createTenant } from "@/lib/db/create-tenant";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { MAX_TENANT_SLUG_LENGTH } from "@/lib/auth-tenant";
import { isMultiTenant } from "@/lib/deployment";
import { defaultTenantSlug } from "@/lib/db/single-project";

export const MIN_SETUP_PASSWORD_LENGTH = 12;
const BCRYPT_COST = 12;

/** True while the install has no district. */
export async function firstRunNeeded(): Promise<boolean> {
  if (isMultiTenant()) return false;
  const existing = await getControlDb().query.tenants.findFirst({ columns: { id: true } });
  return !existing;
}

/** The slug of the district this install already has, if any. */
export async function existingDistrictSlug(): Promise<string | null> {
  const row = await getControlDb().query.tenants.findFirst({ columns: { slug: true } });
  return row?.slug ?? null;
}

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TENANT_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

/**
 * The default district's slug when there is one (DEFAULT_TENANT_SLUG, or
 * "board" in single-project mode): the root redirect sends every visitor there,
 * so the district must live at exactly that address. Otherwise one made from
 * the district's name.
 */
export function firstRunSlug(districtName: string, env: Record<string, string | undefined> = process.env): string {
  const configured = defaultTenantSlug(env);
  if (configured) return configured;
  const fromName = normalizeSlug(districtName);
  return fromName.length >= 2 ? fromName : "board";
}

export interface FirstRunInput {
  districtName: string;
  name: string;
  email: string;
  password: string;
}

/** Field checks, in the order the form shows them. Null when all pass. */
export function validateFirstRun(input: Partial<FirstRunInput>): string | null {
  if (typeof input.districtName !== "string" || !input.districtName.trim()) return "Enter your district's name.";
  if (input.districtName.trim().length > 200) return "The district name is too long.";
  if (typeof input.name !== "string" || !input.name.trim()) return "Enter your name.";
  if (typeof input.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    return "Enter a valid email address.";
  }
  if (typeof input.password !== "string" || input.password.length < MIN_SETUP_PASSWORD_LENGTH) {
    return `Choose a password of at least ${MIN_SETUP_PASSWORD_LENGTH} characters.`;
  }
  if (input.password.length > 200) return "The password is too long.";
  return null;
}

export type FirstRunResult =
  | { ok: true; slug: string }
  | { ok: false; status: number; error: string };

export async function runFirstSetup(input: FirstRunInput): Promise<FirstRunResult> {
  if (!(await firstRunNeeded())) {
    return { ok: false, status: 409, error: "This installation is already set up." };
  }
  const slug = firstRunSlug(input.districtName);
  const email = input.email.trim().toLowerCase();
  const created = await createTenant({
    name: input.districtName.trim(),
    slug,
    // A district's own copy has everything switched on: there is no billing
    // on a self-hosted install, and features stay behind their own settings.
    plan: "CORE_PORTAL_PRO",
    status: "ACTIVE",
    adminEmail: email,
    adminName: input.name.trim(),
    seedExamples: true,
    // The per-district GCP service account is the hosted product's Drive
    // setup; a self-hosted district connects Drive its own way.
    provisionServiceAccount: false,
    // "Email me a sign-in link" on the login page. A district's own copy has
    // no Google client on day one, and the login page shows this button only
    // once email is configured, so switching it on here costs nothing until
    // then. The district can turn it off in the Access section of Settings.
    extraSettings: { selfServiceMagicLinkEnabled: "true" },
  });
  if (!created.ok) {
    return { ok: false, status: created.isConfigError ? 409 : 500, error: created.error };
  }
  const db = await getTenantDb(created.tenant.id);
  await db
    .update(users)
    .set({ passwordHash: await bcrypt.hash(input.password, BCRYPT_COST) })
    .where(eq(users.email, email));
  return { ok: true, slug };
}
