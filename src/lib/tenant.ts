import { headers } from "next/headers";
import { getControlDb } from "./db/control";
import { tenants } from "./db/control-schema";
import { eq } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { isMultiTenant } from "./deployment";
import { TENANT_SIGNATURE_HEADER, verifyTenantSignature } from "./tenant-signature";
import { coldMark } from "./cold-start";
import { scopedTenantContext } from "./tenant-scope";

export type Tenant = InferSelectModel<typeof tenants>;
export type Plan = Tenant["plan"];

// Simple in-memory cache for the default tenant lookup
let defaultTenantCache: { tenant: Tenant | null; fetchedAt: number } | undefined;
const DEFAULT_TENANT_CACHE_TTL = 60_000; // 60 seconds

async function getDefaultTenant(): Promise<Tenant | null> {
  const now = Date.now();
  if (defaultTenantCache && now - defaultTenantCache.fetchedAt < DEFAULT_TENANT_CACHE_TTL) {
    return defaultTenantCache.tenant;
  }
  const slug = process.env.DEFAULT_TENANT_SLUG ?? "board";
  const db = getControlDb();
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.slug, slug) }) ?? null;
  defaultTenantCache = { tenant, fetchedAt: now };
  return tenant;
}

export interface TenantContext {
  id: string | null;
  plan: Plan;
  slug: string | null;
}

/**
 * Resolve the current tenant from request headers (set by proxy).
 *
 * Multi-tenant HTTP requests without an x-tenant-id header (e.g. unslugged
 * /admin/* paths) return a null context instead of silently falling back
 * to the platform default tenant — that fallback previously caused
 * cross-tenant writes when a user on /admin/settings saved data that
 * landed in the default tenant instead of their own.
 *
 * Non-HTTP contexts (cron jobs, boot scripts — where `headers()` throws)
 * also return null in multi-tenant deployments: there's no way to know
 * which tenant the caller means, so cron/iteration code must explicitly
 * pass a tenantId or iterate over tenants itself.
 *
 * Single-tenant deployments always fall back to the default tenant, since
 * there is only one tenant and unslugged URLs are the normal entry point.
 */
async function resolveTenantContextFromAuth(): Promise<TenantContext | null> {
  try {
    const { auth } = await import("./auth");
    const session = await auth();
    if (!session?.user?.tenantId || session.user.role === "PLATFORM_ADMIN") {
      return null;
    }
    const tenant = await getTenantById(session.user.tenantId);
    if (!tenant) return null;
    return { id: tenant.id, plan: tenant.plan, slug: tenant.slug };
  } catch {
    return null;
  }
}

/**
 * The district named by the URL, on a page rendered under src/app/[tenant]/ —
 * the routes the proxy does NOT front, so there are no signed x-tenant-*
 * headers to read. `undefined` everywhere else: the (app) routes, route
 * handlers (root params are not available there), scripts and tests.
 *
 * Trusting it needs no signature. The proxy derived its headers from this
 * same first path segment; the signature only proved that a header set came
 * from the proxy rather than from a client, and a root param cannot come from
 * a client at all. What the proxy's lookup decided — that the district exists
 * and is not suspended — is decided here too: anything else resolves to no
 * tenant, which getTenantDb() and resolveAuth() refuse.
 */
type RootParamReader = () => Promise<string | undefined>;
let readRootTenant: RootParamReader | null = null;

/**
 * Called once, at load, by src/lib/tenant-root-param.ts — which only
 * src/app/[tenant]/layout.tsx imports. `next/root-params` cannot be imported
 * here: this module is also loaded by the proxy, route handlers and
 * instrumentation, and the compiler refuses the import in all three.
 */
export function registerRootTenantReader(reader: RootParamReader): void {
  readRootTenant = reader;
}

async function tenantFromRootParam(): Promise<TenantContext | undefined> {
  if (!readRootTenant) return undefined;
  let slug: string | undefined;
  try {
    slug = await readRootTenant();
  } catch {
    // Not inside a [tenant] page render (a route handler, a server action).
    return undefined;
  }
  if (!slug) return undefined;
  const t = await getTenantBySlug(slug).catch(() => null);
  if (!t || t.status === "SUSPENDED") return { id: null, plan: "DEFAULT", slug: null };
  return { id: t.id, plan: t.plan, slug: t.slug };
}

export async function getTenantContext(): Promise<TenantContext> {
  // Nearly every page and API request reaches this first (the root layout
  // does, before anything else); see src/lib/cold-start.ts.
  coldMark("app:first-code", { via: "tenant-context" });
  const scoped = scopedTenantContext();
  if (scoped) return scoped;
  const fromUrl = await tenantFromRootParam();
  if (fromUrl) return fromUrl;
  const multiTenant = isMultiTenant();
  try {
    const hdrs = await headers();
    const id = hdrs.get("x-tenant-id");
    const plan = hdrs.get("x-tenant-plan");
    const slug = hdrs.get("x-tenant-slug");
    // Only trust the x-tenant-* headers when they carry the proxy's HMAC
    // signature. A forged header set on a proxy-excluded path (e.g. /foo.svg)
    // has no valid signature and is ignored — preventing cross-tenant reads.
    // See src/lib/tenant-signature.ts.
    //
    // The signature now covers the plan and slug as well as the id, so the
    // header IS the registry's answer, attested: the proxy read the row from
    // `tenants` in this same request and signed what it found. This used to
    // re-read the registry here to re-derive the plan, which put a control-DB
    // round trip in front of the root layout of every page — for a value that
    // could not disagree with the header by more than the 60s tenant cache the
    // proxy itself was reading from.
    if (
      id &&
      plan !== null &&
      slug !== null &&
      verifyTenantSignature({ id, plan, slug }, hdrs.get(TENANT_SIGNATURE_HEADER))
    ) {
      return { id, plan: plan as Plan, slug };
    }
    // No tenant header (or an unsigned/forged one) — caller handles null
    if (multiTenant) {
      const fromAuth = await resolveTenantContextFromAuth();
      if (fromAuth) return fromAuth;
      return { id: null, plan: "DEFAULT", slug: null };
    }
    // Single-tenant HTTP — fall through to default-tenant fallback below
  } catch {
    // Non-HTTP context (or a transient error in `headers()`). In multi-tenant
    // deployments we still refuse to fall back to the default tenant — silent
    // default-tenant writes are worse than a loud failure at the call site.
    if (multiTenant) {
      const fromAuth = await resolveTenantContextFromAuth();
      if (fromAuth) return fromAuth;
      return { id: null, plan: "DEFAULT", slug: null };
    }
  }
  const tenant = await getDefaultTenant();
  return {
    id: tenant?.id ?? null,
    plan: tenant?.plan ?? "DEFAULT",
    slug: tenant?.slug ?? null,
  };
}

/** Convenience wrapper — returns just the tenant ID. */
export async function getTenantId(): Promise<string | null> {
  return (await getTenantContext()).id;
}

/** Convenience wrapper — returns just the tenant plan. */
export async function getTenantPlan(): Promise<Plan> {
  return (await getTenantContext()).plan;
}

/** Convenience wrapper — returns just the tenant slug. */
export async function getTenantSlug(): Promise<string | null> {
  return (await getTenantContext()).slug;
}

// Simple in-memory caches for tenant registry lookups (control DB). Both
// lookup directions stay cached — slug is the proxy's per-request hot path —
// and a hit on either populates both.
const tenantCache = new Map<string, { tenant: Tenant; expiresAt: number }>();
const tenantByIdCache = new Map<string, { tenant: Tenant; expiresAt: number }>();
const TENANT_CACHE_TTL = 60_000; // 60 seconds

function cacheTenant(tenant: Tenant): void {
  const entry = { tenant, expiresAt: Date.now() + TENANT_CACHE_TTL };
  tenantCache.set(tenant.slug, entry);
  tenantByIdCache.set(tenant.id, entry);
}

export function clearTenantCache(): void {
  tenantCache.clear();
  tenantByIdCache.clear();
  defaultTenantCache = undefined;
}

/** Look up a tenant by its slug. Cached for 60s. */
export async function getTenantBySlug(slug: string): Promise<Tenant | null> {
  const cached = tenantCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.tenant;
  }

  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.slug, slug),
  });
  if (tenant) cacheTenant(tenant);
  return tenant ?? null;
}

/** Look up a tenant by its id. Cached for 60s. */
export async function getTenantById(id: string): Promise<Tenant | null> {
  const cached = tenantByIdCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.tenant;
  }

  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, id),
  });
  if (tenant) cacheTenant(tenant);
  return tenant ?? null;
}
