/**
 * Shared entry checks for the /api/policies routes.
 *
 * Every policy route runs the same sequence — authenticate, confirm the tenant
 * is on Pro, then open the tenant database — so it lives here once rather than
 * eight times. The return shape stays the repo's discriminated union, so call
 * sites keep the familiar `if ("response" in result) return result.response;`.
 */
import { NextResponse } from "next/server";
import { requireAuth, requireRole, type AuthenticatedUser } from "@/lib/api-auth";
import { proEnabled } from "@/lib/config";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { hostedStorageUnavailableResponse } from "@/lib/storage/tenant";

export interface PolicyContext {
  user: AuthenticatedUser;
  db: TenantDatabase;
}

/**
 * Any authenticated member of the tenant — the read/query surface. READER is
 * excluded: that role exists to expose only the published archive, and the
 * policy library is internal governance material.
 */
export async function requirePolicyReader(): Promise<
  { ctx: PolicyContext } | { response: NextResponse }
> {
  const result = await requireAuth();
  if ("response" in result) return result;
  if (result.user.role === "READER") {
    return {
      response: NextResponse.json({ error: "Insufficient permissions" }, { status: 403 }),
    };
  }
  return afterAuth(result.user);
}

/**
 * SUPERUSER (and PLATFORM_ADMIN, which passes every role check) — the surface
 * that uploads, re-indexes, and deletes policy documents.
 */
export async function requirePolicyAdmin(): Promise<
  { ctx: PolicyContext } | { response: NextResponse }
> {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result;
  return afterAuth(result.user);
}

async function afterAuth(
  user: AuthenticatedUser
): Promise<{ ctx: PolicyContext } | { response: NextResponse }> {
  if (!proEnabled(await getTenantPlan())) {
    return {
      response: NextResponse.json(
        { error: "The library requires the paid plan" },
        { status: 403 }
      ),
    };
  }
  // The district's own switch, on top of the plan floor. Checked here rather
  // than per route so turning the Library off closes every endpoint at once —
  // read, upload, reindex and delete — with no route left to be forgotten.
  const gate = await requireFeature("libraryEnabled");
  if (gate) return { response: gate };
  // Library manuals live in hosted object storage unconditionally — never in a
  // district's Drive, whatever their fileWritesTo setting says. Gated here so a
  // district with no hosted storage (a Neon region without object storage, or
  // a local tenant with none configured) says so plainly everywhere, instead of
  // 502ing at upload and 404ing in the viewer.
  const tenantId = await getTenantId();
  if (!tenantId || !(await tenantHostedStorageAvailable(tenantId))) {
    return { response: hostedStorageUnavailableResponse() };
  }
  // Opened only after auth, per the repo's route convention.
  const db = await getTenantDb();
  return { ctx: { user, db } };
}
