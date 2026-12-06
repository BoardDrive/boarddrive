/**
 * Single-Neon-project mode — one district, everything in one Neon project.
 *
 * For a district installing its own copy on Vercel with Neon added from the
 * Vercel Marketplace (billed on the Vercel invoice). That kind of Neon account
 * (a "Vercel-managed" organization) cannot create projects through the Neon
 * API, which the normal path needs: every district is its own Neon project.
 * Here, instead:
 *
 *   control database   the project's default database (DATABASE_URL)
 *   district database  a second database in the SAME project, created with
 *                      CREATE DATABASE — the same path local development uses
 *   district files     the same project's object-storage bucket, when a Neon
 *                      API key and the project id are configured
 *
 * One project means one restore point: restoring it rolls back the control
 * database, the district database and the files together.
 *
 * On with NEON_SINGLE_PROJECT=true, off with "false". Unset, it follows the
 * build: on in the public self-hosted release (src/lib/distribution.ts), off
 * here. Two rules follow from it:
 *   - the district row never records a Neon project id. Deleting a district
 *     deletes its project when one is recorded, and here that project also
 *     holds the control database;
 *   - only one district may exist. A second would share the project, its
 *     bucket and its restore point with the first.
 */

import { SELF_HOSTED_RELEASE } from "@/lib/distribution";

export function singleNeonProjectMode(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env.NEON_SINGLE_PROJECT?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return SELF_HOSTED_RELEASE;
}

/**
 * The district the root URL sends visitors to: DEFAULT_TENANT_SLUG, or "board"
 * in single-project mode, so the Deploy button needs one prompt fewer (the rest
 * of single-tenant code already falls back to "board"). Null otherwise: the
 * hosted multi-tenant product has no default district.
 */
export function defaultTenantSlug(env: Record<string, string | undefined> = process.env): string | null {
  const configured = env.DEFAULT_TENANT_SLUG?.trim().toLowerCase();
  if (configured) return configured;
  return singleNeonProjectMode(env) ? "board" : null;
}

/**
 * The control database's direct (non-pooled) URL. CREATE DATABASE and
 * migrations need a direct connection. The Vercel Neon integration provides
 * one as DATABASE_URL_UNPOOLED (and POSTGRES_URL_NON_POOLING); otherwise
 * Neon's pooled host is the direct host with "-pooler" on its first label.
 */
export function unpooledControlUrl(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.DATABASE_URL_UNPOOLED?.trim() || env.POSTGRES_URL_NON_POOLING?.trim();
  if (explicit) return explicit;
  const pooled = env.DATABASE_URL?.trim();
  if (!pooled) throw new Error("DATABASE_URL is not set");
  const url = new URL(pooled);
  const [first, ...rest] = url.hostname.split(".");
  if (first.endsWith("-pooler")) {
    url.hostname = [first.slice(0, -"-pooler".length), ...rest].join(".");
  }
  return url.toString();
}

/**
 * This install's Neon project id: the `neonProjectId` platform setting (env
 * NEON_PROJECT_ID), else found with the API key from the endpoint in
 * DATABASE_URL and saved, so nobody has to copy it out of the Neon console.
 * Null when there is no key or the key cannot see the project.
 */
export async function singleProjectNeonId(): Promise<string | null> {
  const { getPlatformSetting, setPlatformSetting } = await import("@/lib/settings");
  const saved = (await getPlatformSetting("neonProjectId"))?.trim();
  if (saved) return saved;
  const { findProjectByEndpoint, neonApiKeyAvailable, neonEndpointIdFromUrl } = await import("@/lib/neon/api");
  if (!(await neonApiKeyAvailable())) return null;
  const endpointId = neonEndpointIdFromUrl(process.env.DATABASE_URL);
  if (!endpointId) return null;
  const found = await findProjectByEndpoint(endpointId);
  if (found) await setPlatformSetting("neonProjectId", found);
  return found;
}

/**
 * Where this project's file bucket lives, or null when storage cannot be
 * provisioned automatically: no Neon API key (env NEON_API_KEY or the
 * `neonApiKey` platform setting), or no project id it can find.
 */
export async function singleProjectStorageTarget(): Promise<{ projectId: string; branchId: string } | null> {
  const { getDefaultBranchId, neonApiKeyAvailable } = await import("@/lib/neon/api");
  if (!(await neonApiKeyAvailable())) return null;
  const projectId = await singleProjectNeonId();
  if (!projectId) return null;
  const branchId = await getDefaultBranchId(projectId);
  if (!branchId) throw new Error(`No default branch found for Neon project ${projectId}`);
  return { projectId, branchId };
}
