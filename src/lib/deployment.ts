/**
 * DEPLOYMENT_MODE controls UI features only, not the core data architecture.
 * Isolation is physical in both modes: every tenant has its own database and
 * every access goes through `getTenantDb()`. Changing the mode does not change
 * a single data path — it changes which surfaces are rendered.
 *
 * - single-tenant: One pre-seeded tenant, no public signup, no platform admin UI.
 * - multi-tenant: Multiple tenants, public signup, platform admin UI.
 */
export type DeploymentMode = "single-tenant" | "multi-tenant";

export function getDeploymentMode(): DeploymentMode {
  return (process.env.DEPLOYMENT_MODE as DeploymentMode) ?? "single-tenant";
}

export function isMultiTenant(): boolean {
  return getDeploymentMode() === "multi-tenant";
}

export function isSingleTenant(): boolean {
  return getDeploymentMode() !== "multi-tenant";
}
