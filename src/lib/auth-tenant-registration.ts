import { getTenantById, type Tenant } from "./tenant";

export type TenantRegistration = "registered" | "gone" | "unknown";

/**
 * Is the tenant a session token names still in the registry?
 *
 * A token outlives its district: delete a tenant and every browser still
 * holding one of its sessions fails to open the tenant database on every
 * `auth()` call (several per page), logging an error each time. That is an
 * expected state with a defined answer — the token no longer belongs to
 * anything — not a database fault. "unknown" is a registry read that failed,
 * which IS a fault and is logged.
 */
export async function tenantRegistration(
  tenantId: string,
  lookup: (id: string) => Promise<Tenant | null> = getTenantById,
): Promise<TenantRegistration> {
  try {
    return (await lookup(tenantId)) ? "registered" : "gone";
  } catch (err) {
    console.error("[auth.jwt] tenant registry lookup failed:", err);
    return "unknown";
  }
}
