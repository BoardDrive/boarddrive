/**
 * Give an EXISTING district hosted file storage — the "Set up file storage"
 * button on /platform/tenants.
 *
 * On a self-hosted single-project install the district is usually created
 * before anyone has made a Neon API key, so provisioning skipped storage (a
 * supported state). The platform admin pastes a Neon API key into "Set up file
 * storage" (or sets NEON_API_KEY); the project id is found from DATABASE_URL
 * with that key, and this attaches the project's bucket. A district on its own Neon project gets that project's bucket; a
 * local district gets the env-configured store.
 */
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { eq } from "drizzle-orm";
import {
  findProjectByEndpoint,
  getDefaultBranchId,
  neonApiConfigured,
  neonApiKeyAvailable,
  neonEndpointIdFromUrl,
} from "@/lib/neon/api";
import {
  integrationStorageEnv,
  localStorageConfigFromEnv,
  provisionStorageFromIntegrationEnv,
  provisionTenantStorage,
} from "@/lib/neon/storage";
import { singleNeonProjectMode, singleProjectNeonId, singleProjectStorageTarget } from "@/lib/db/single-project";
import { hasHostedStorage, setHostedStorage, type HostedStorageConfig } from "./tenant-storage-config";
import { evictTenantStore } from "./tenant-store";

export type AttachStorageStatus =
  | { hasStorage: true }
  | {
      hasStorage: false;
      canProvision: boolean;
      reason: string | null;
      /** Single-project install with no Neon key yet: the panel asks for one. */
      needsKey?: boolean;
    };

export type AttachStorageResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

type Target =
  | { kind: "neon"; projectId: string; branchId: string }
  | { kind: "env"; config: HostedStorageConfig }
  | { kind: "integration" }
  | { kind: "none"; reason: string; needsKey?: boolean };

const NEEDS_NEON_KEY =
  "Paste a Neon API key to set it up. In Neon: Account settings → API keys → Create.";
const KEY_CANNOT_SEE_PROJECT =
  "This Neon API key can't see the Neon project this install runs on. Create the key while signed " +
  "in to the Neon account that holds it (from Vercel: Storage → your database → Open in Neon).";

/** Where storage would come from, without creating anything. */
async function resolveTarget(neonProjectId: string | null, resolveBranch: boolean): Promise<Target> {
  if (neonProjectId) {
    if (!neonApiConfigured()) return { kind: "none", reason: "NEON_API_KEY is not set." };
    if (!resolveBranch) return { kind: "neon", projectId: neonProjectId, branchId: "" };
    const branchId = await getDefaultBranchId(neonProjectId);
    if (!branchId) return { kind: "none", reason: `No default branch found for Neon project ${neonProjectId}.` };
    return { kind: "neon", projectId: neonProjectId, branchId };
  }
  if (singleNeonProjectMode()) {
    // The credential Neon's Vercel integration synced (AWS_*) needs no API key.
    if (integrationStorageEnv()) return { kind: "integration" };
    if (!(await neonApiKeyAvailable())) return { kind: "none", reason: NEEDS_NEON_KEY, needsKey: true };
    if (!resolveBranch) {
      const projectId = await singleProjectNeonId();
      return projectId ? { kind: "neon", projectId, branchId: "" } : { kind: "none", reason: KEY_CANNOT_SEE_PROJECT };
    }
    const target = await singleProjectStorageTarget();
    return target ? { kind: "neon", ...target } : { kind: "none", reason: KEY_CANNOT_SEE_PROJECT };
  }
  const config = localStorageConfigFromEnv();
  return config
    ? { kind: "env", config }
    : { kind: "none", reason: "No storage is configured for this deployment (LOCAL_STORAGE_* is not set)." };
}

async function tenantProjectId(tenantId: string): Promise<{ found: boolean; neonProjectId: string | null }> {
  const row = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { neonProjectId: true },
  });
  return { found: !!row, neonProjectId: row?.neonProjectId ?? null };
}

export async function hostedStorageStatus(tenantId: string): Promise<AttachStorageStatus | null> {
  const tenant = await tenantProjectId(tenantId);
  if (!tenant.found) return null;
  if (await hasHostedStorage(tenantId)) return { hasStorage: true };
  const target = await resolveTarget(tenant.neonProjectId, false);
  if (target.kind !== "none") return { hasStorage: false, canProvision: true, reason: null };
  return target.needsKey
    ? { hasStorage: false, canProvision: false, reason: target.reason, needsKey: true }
    : { hasStorage: false, canProvision: false, reason: target.reason };
}

/**
 * Check a pasted Neon API key against this install's own project and save it
 * (with the project id) as platform settings. Single-project installs only:
 * elsewhere the key is an org-wide credential that belongs in the environment.
 */
async function adoptNeonApiKey(rawKey: string): Promise<AttachStorageResult> {
  if (!singleNeonProjectMode()) {
    return { ok: false, status: 400, error: "Set NEON_API_KEY in the deployment's environment instead." };
  }
  const key = rawKey.trim();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) {
    return { ok: false, status: 400, error: "That doesn't look like a Neon API key." };
  }
  const endpointId = neonEndpointIdFromUrl(process.env.DATABASE_URL);
  if (!endpointId) {
    return { ok: false, status: 400, error: "DATABASE_URL is not a Neon database, so there is no Neon storage to set up." };
  }
  let projectId: string | null;
  try {
    projectId = await findProjectByEndpoint(endpointId, key);
  } catch (err) {
    return { ok: false, status: 400, error: err instanceof Error ? err.message : "Neon refused this key." };
  }
  if (!projectId) return { ok: false, status: 400, error: KEY_CANNOT_SEE_PROJECT };
  const { clearSettingsCache, setPlatformSetting } = await import("@/lib/settings");
  await setPlatformSetting("neonApiKey", key);
  await setPlatformSetting("neonProjectId", projectId);
  clearSettingsCache();
  return { ok: true };
}

export async function attachHostedStorage(
  tenantId: string,
  options: { neonApiKey?: string } = {}
): Promise<AttachStorageResult> {
  const tenant = await tenantProjectId(tenantId);
  if (!tenant.found) return { ok: false, status: 404, error: "Tenant not found." };
  if (await hasHostedStorage(tenantId)) {
    return { ok: false, status: 409, error: "This district already has file storage." };
  }
  if (options.neonApiKey !== undefined) {
    const adopted = await adoptNeonApiKey(options.neonApiKey);
    if (!adopted.ok) return adopted;
  }
  const target = await resolveTarget(tenant.neonProjectId, true);
  if (target.kind === "none") return { ok: false, status: 400, error: target.reason };

  let config: HostedStorageConfig | null;
  if (target.kind === "env") {
    config = target.config;
  } else if (target.kind === "integration") {
    config = await provisionStorageFromIntegrationEnv();
    if (!config) return { ok: false, status: 400, error: "The Neon integration's storage credential is incomplete." };
  } else {
    config = await provisionTenantStorage(target.projectId, target.branchId);
    if (!config) {
      return {
        ok: false,
        status: 400,
        error:
          "This Neon project's region has no object storage. Use Google Drive for files, or create the " +
          "Neon project in a region with object storage (US East, Europe Central, Asia Pacific Southeast).",
      };
    }
  }
  await setHostedStorage(tenantId, config);
  evictTenantStore(tenantId);
  return { ok: true };
}
