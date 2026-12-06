/**
 * Federation's configuration questions, with no Google SDK attached.
 *
 * Split out of ./federation.ts so that answering "is federation configured?"
 * (an env lookup) does not load `@googleapis/drive`, which ./federation.ts
 * needs only to build clients. `/api/config/public`, which many pages call as
 * they load, asks exactly that question via drive-credential.ts, and the static
 * SDK import made every cold instance of it load the Drive client and its auth
 * library (~40 packages) to answer it. ./federation.ts re-exports all of this,
 * so existing imports keep working; import from here where only configuration
 * is needed.
 */

/**
 * Where the workload identity pool lives. Env, not `platform_settings`:
 * these are not secrets, they must not be settable from a tenant-facing
 * settings form, and reading them synchronously keeps `federationConfigured()`
 * out of the async settings cache that every Drive call would otherwise wait on.
 */
export interface FederationConfig {
  /** GCP project NUMBER (not id) that owns the pool. */
  projectNumber: string;
  poolId: string;
  providerId: string;
}

function env(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

export function federationConfig(): FederationConfig | null {
  const projectNumber = env("GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER");
  const poolId = env("GCP_WORKLOAD_IDENTITY_POOL_ID");
  const providerId = env("GCP_WORKLOAD_IDENTITY_PROVIDER_ID");
  if (!projectNumber || !poolId || !providerId) return null;
  return { projectNumber, poolId, providerId };
}

/**
 * Can this deployment mint Google credentials without a key?
 *
 * Deliberately does NOT check for a request-scoped OIDC token: that only exists
 * during an invocation, and this is called from module-level guards and from
 * scripts. A configured deployment that cannot produce a token is a failure to
 * report, not a reason to quietly use a stored key — see `federatedAuth`.
 */
export function federationConfigured(): boolean {
  return federationConfig() !== null;
}

/** The platform service account to impersonate for platform-level Google work. */
export function platformServiceAccountEmail(): string | null {
  return env("GCP_PLATFORM_SERVICE_ACCOUNT_EMAIL");
}

/** Federation is usable for PLATFORM work only if we also know who to become. */
export function platformFederationConfigured(): boolean {
  return federationConfigured() && !!platformServiceAccountEmail();
}

export function audienceFor(cfg: FederationConfig): string {
  return (
    `//iam.googleapis.com/projects/${cfg.projectNumber}` +
    `/locations/global/workloadIdentityPools/${cfg.poolId}/providers/${cfg.providerId}`
  );
}

/**
 * The principal the GCP-side IAM bindings name.
 *
 * Every service account we impersonate must grant
 * `roles/iam.workloadIdentityUser` to this principalSet — `grantFederatedAccess`
 * in ./tenant-service-account-provisioning.ts does that for district accounts.
 * Scoped to `attribute.environment/production` so a binding cannot accidentally
 * be broader than the provider's own condition.
 */
export function federatedPrincipalSet(environment = "production"): string | null {
  const cfg = federationConfig();
  if (!cfg) return null;
  return (
    `principalSet://iam.googleapis.com/projects/${cfg.projectNumber}` +
    `/locations/global/workloadIdentityPools/${cfg.poolId}` +
    `/attribute.environment/${environment}`
  );
}
