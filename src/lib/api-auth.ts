import { cache } from "react";
import { NextResponse } from "next/server";
import { auth } from "./auth";
import {
  PLATFORM_ADMIN_USER_ID,
  PLATFORM_ADMIN_SHADOW_EMAIL,
  tenantRoleFromDb,
} from "./platform-admin";
import { getTenantDb } from "./db/tenant-db";
import { users } from "./db/schema";
import { eq } from "drizzle-orm";
import { getTenantId, getTenantById } from "./tenant";
import { getCachedMembership, setCachedMembership, type CachedMembership } from "./membership-cache";
import { sessionPredatesPasswordChange } from "./passwords";
import type { Role } from "./types";
import { coldMark } from "./cold-start";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  tenantId: string | null;
}

// Tenant DBs where this process has already ensured the platform admin's
// shadow user row exists (FK targets like agendaItems.createdBy reference
// users.id, and the env-defined platform admin has no natural row).
const platformAdminEnsured = new Set<string>();

async function ensurePlatformAdminRow(tenantId: string): Promise<void> {
  if (platformAdminEnsured.has(tenantId)) return;
  const db = await getTenantDb(tenantId);
  const existing = await db.query.users.findFirst({
    where: eq(users.id, PLATFORM_ADMIN_USER_ID),
  });
  if (!existing) {
    try {
      await db.insert(users).values({
        id: PLATFORM_ADMIN_USER_ID,
        email: PLATFORM_ADMIN_SHADOW_EMAIL,
        name: "Platform Admin",
        role: "SUPERUSER",
      });
    } catch (err) {
      // Most likely the sentinel email is somehow taken. Don't retry on every
      // request — reads work without the row; only FK writes would fail.
      console.warn(
        `[api-auth] could not create platform-admin shadow row in tenant ${tenantId}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  platformAdminEnsured.add(tenantId);
}

/**
 * Core auth resolution: session → tenant → tenant-DB user row → AuthenticatedUser.
 * Membership IS the existence of the user's row in this tenant's database —
 * there is no separate membership table in the database-per-tenant model.
 * Returns null for each failure reason so callers can decide how to respond.
 *
 * Wrapped in React's `cache()` so it runs at most once per request. A page
 * render routinely resolves it more than once — the root layout and the page
 * itself, or a page and the helpers it calls — and each resolution is a
 * session read plus an authoritative SELECT against the tenant's user row.
 * The dedupe is per-request; outside a request scope `cache()` is a no-op
 * passthrough. It is NOT what bounds staleness any more — that SELECT is now
 * served from a per-instance cache for MEMBERSHIP_CACHE_TTL_MS, so a role
 * change takes effect on the next resolution AFTER that window rather than on
 * the very next request. See @/lib/membership-cache.
 */
const resolveAuth = cache(async function resolveAuth(): Promise<
  | { user: AuthenticatedUser }
  | { reason: "unauthenticated" | "no-tenant" | "no-membership" }
> {
  coldMark("app:first-code", { via: "auth" });
  const session = await auth();
  // First session read: the Auth.js config (a settings read) plus the JWT.
  coldMark("auth:first-session");
  if (!session?.user) return { reason: "unauthenticated" };

  const tenantId = await getTenantId();

  // PLATFORM_ADMIN has global access without a tenant-DB row — and no
  // tenant context required, since /platform/* routes are intentionally
  // unslugged. Check this BEFORE the no-tenant gate below.
  if (session.user.role === "PLATFORM_ADMIN") {
    if (tenantId) {
      // Acting inside a tenant: make sure FK writes (createdBy, etc.) have a
      // row to point at. Failure shouldn't block read access.
      await ensurePlatformAdminRow(tenantId).catch((err) =>
        console.error("[api-auth] ensurePlatformAdminRow failed:", err)
      );
    }
    return {
      user: {
        id: session.user.id,
        name: session.user.name ?? "",
        email: session.user.email ?? "",
        role: "PLATFORM_ADMIN",
        tenantId,
      },
    };
  }

  if (!tenantId) return { reason: "no-tenant" };

  // Cheap gate: the JWT is bound to one tenant at sign-in. A session minted
  // for tenant A presented on tenant B's hostname is never a member here.
  if (session.user.tenantId !== tenantId) return { reason: "no-membership" };

  // Suspended tenants get a clean 403 here rather than the 500 that
  // getTenantDb()'s throw would produce. Cached lookup — no extra DB hit in
  // steady state.
  const tenant = await getTenantById(tenantId);
  if (tenant?.status === "SUSPENDED") return { reason: "no-membership" };

  // A membership this instance resolved recently. The read below is the last
  // database round trip left on the auth path, and it is paid by every
  // protected request — every autosave PUT included. See
  // @/lib/membership-cache for what the window costs and what it does not
  // reach (suspension above is checked before this point, on its own window).
  // A session that began before the account's password was last changed or
  // reset is over (the jwt callback ends it too, on its slower refresh). An
  // impersonation is judged by the impersonator's own sign-in, not here.
  const stale = (m: CachedMembership) =>
    !session.user.impersonator &&
    sessionPredatesPasswordChange(session.user.signedInAt, m.passwordChangedAt);

  const cached = getCachedMembership(tenantId, session.user.id);
  if (cached) {
    if (stale(cached)) return { reason: "unauthenticated" };
    const { passwordChangedAt: _changed, ...user } = cached;
    return { user: { ...user, tenantId } };
  }

  // Authoritative check: the user's row in THIS tenant's database.
  const db = await getTenantDb(tenantId);
  const dbUser = await db.query.users.findFirst({
    where: eq(users.id, session.user.id),
  });

  // Deliberately not cached: a refusal must not outlive the reason for it, or
  // adding a user to a district would leave them locked out for the window.
  if (!dbUser) return { reason: "no-membership" };

  const member = {
    id: dbUser.id,
    name: dbUser.name ?? "",
    email: dbUser.email ?? "",
    // Never let the column itself confer platform admin — see tenantRoleFromDb.
    role: tenantRoleFromDb(dbUser.role, "STAFF"),
    passwordChangedAt: dbUser.passwordChangedAt?.getTime() ?? null,
  };
  setCachedMembership(tenantId, dbUser.id, member);
  if (stale(member)) return { reason: "unauthenticated" };

  const { passwordChangedAt: _changed, ...user } = member;
  return { user: { ...user, tenantId } };
});

/**
 * Get the authenticated user with their role from the tenant's user table.
 * Returns null if not authenticated or not a member of the current tenant.
 */
export async function getAuthUser(): Promise<AuthenticatedUser | null> {
  const result = await resolveAuth();
  return "user" in result ? result.user : null;
}

/**
 * Require authentication against the user's row in the request's tenant
 * database — membership IS the existence of that row (there is no membership
 * table). Resolved through the membership cache, so a removal or demotion is
 * seen within MEMBERSHIP_CACHE_TTL_MS rather than immediately.
 * Returns a discriminated union: `{ user }` on success, `{ response }` on failure.
 */
export async function requireAuth(): Promise<
  { user: AuthenticatedUser } | { response: NextResponse }
> {
  const result = await resolveAuth();
  if ("user" in result) return result;

  const statusMap = {
    unauthenticated: { error: "Authentication required", status: 401 },
    "no-tenant": { error: "No tenant context", status: 400 },
    "no-membership": { error: "Not a member of this organization", status: 403 },
  } as const;

  const { error, status } = statusMap[result.reason];
  return { response: NextResponse.json({ error }, { status }) };
}

/**
 * Require a specific role within the current tenant.
 * Returns 403 response if insufficient permissions.
 */
export async function requireRole(
  ...roles: Role[]
): Promise<{ user: AuthenticatedUser } | { response: NextResponse }> {
  const result = await requireAuth();
  if ("response" in result) return result;

  // PLATFORM_ADMIN passes any role check — it's the highest privilege level
  if (result.user.role !== "PLATFORM_ADMIN" && !roles.includes(result.user.role)) {
    return {
      response: NextResponse.json(
        { error: "Insufficient permissions" },
        { status: 403 }
      ),
    };
  }
  return result;
}
