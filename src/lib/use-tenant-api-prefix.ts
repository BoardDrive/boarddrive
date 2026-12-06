"use client";

import { usePathname } from "next/navigation";

import { DEMO_SLUG, isDemoPath } from "@/lib/demo/constants";
import { useRole } from "@/lib/role-context";

/**
 * Tenant slug for `createApi`, honoring the URL when the visitor is on /demo.
 *
 * The demo wraps the real editor in its own RoleProvider, but a few cold paths
 * (hydration ordering, a return navigation) have been seen to read the outer
 * session's slug while the pathname is still under /demo. Building API URLs
 * from the path keeps those calls on `/demo/api/...` and the fetch shim.
 */
export function useTenantApiSlug(): string | null {
  const pathname = usePathname();
  const { tenantSlug } = useRole();
  if (isDemoPath(pathname)) return DEMO_SLUG;
  return tenantSlug;
}

export function useTenantApiPrefix(): string {
  const slug = useTenantApiSlug();
  return slug ? `/${slug}` : "";
}
