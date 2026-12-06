import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { logAuthEvent } from "@/lib/auth-log";
import {
  setImpersonationCookie,
  clearImpersonationCookie,
} from "@/lib/impersonation";

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  // Block nested impersonation: the session must reflect the real user,
  // not an already-impersonated identity. `impersonator` exists only on the
  // token overlay, so this one check has to read the session directly.
  if (session.user.impersonator) {
    return NextResponse.json(
      { error: "Stop the current impersonation before starting a new one" },
      { status: 400 }
    );
  }

  // The privilege decision, though, comes from getAuthUser rather than the
  // token: the JWT's role is only refreshed every ROLE_REFRESH_TTL_MS, and
  // handing a demoted SUPERUSER an hour in which they can still assume other
  // people's identities is the last place that staleness should be tolerated.
  const actor = await getAuthUser();
  if (!actor) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const isPlatformAdmin = actor.role === "PLATFORM_ADMIN";
  const isSuperuser = actor.role === "SUPERUSER";

  if (!isPlatformAdmin && !isSuperuser) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => null) as { userId?: string; tenantId?: string } | null;
  const targetId = body?.userId?.trim();
  if (!targetId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }
  if (targetId === actor.id) {
    return NextResponse.json({ error: "Cannot impersonate yourself" }, { status: 400 });
  }

  if (isPlatformAdmin) {
    // PLATFORM_ADMIN impersonates across tenants: the cookie stores
    // "<tenantId>:<userId>" and the JWT callback looks the target up in
    // THEIR tenant's database (see src/lib/auth.ts).
    const tenantId = body?.tenantId?.trim();
    if (!tenantId) {
      return NextResponse.json({ error: "tenantId is required" }, { status: 400 });
    }
    let target;
    try {
      const db = await getTenantDb(tenantId);
      target = await db.query.users.findFirst({ where: eq(users.id, targetId) });
    } catch {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }
    if (!target) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    // Impersonation acts with the target's full permissions and, unlike the
    // magic-link path, leaves no artifact of its own — so record who assumed
    // whom. Structured like the sign-in lines (src/lib/auth-log.ts). This one
    // stays at warn on purpose: a platform admin crossing into a district is
    // the case worth alerting on, so it must remain filterable by level.
    logAuthEvent(
      {
        event: "impersonation_start",
        outcome: "success",
        reason: "PLATFORM_ADMIN",
        actorId: actor.id,
        actorRole: actor.role,
        email: actor.email,
        targetId: target.id,
        targetRole: target.role,
        targetEmail: target.email,
        tenantId,
      },
      "warn"
    );
    await setImpersonationCookie(actor.id, `${tenantId}:${target.id}`);
    return NextResponse.json({ success: true });
  }

  // SUPERUSER can only impersonate users within their own tenant, and only
  // those with roles below SUPERUSER. Cookie stays a plain "<userId>".
  const tenantId = actor.tenantId;
  if (!tenantId) {
    return NextResponse.json({ error: "No tenant context" }, { status: 400 });
  }
  const db = await getTenantDb(tenantId);
  const target = await db.query.users.findFirst({ where: eq(users.id, targetId) });
  if (!target) {
    return NextResponse.json({ error: "User not found in your organization" }, { status: 404 });
  }
  if (target.role === "SUPERUSER" || target.role === "PLATFORM_ADMIN") {
    return NextResponse.json(
      { error: "Cannot impersonate users with equal or higher privileges" },
      { status: 403 }
    );
  }

  // A superuser acting inside their own district is routine: info, not warn.
  logAuthEvent(
    {
      event: "impersonation_start",
      outcome: "success",
      reason: "SUPERUSER",
      actorId: actor.id,
      actorRole: actor.role,
      email: actor.email,
      targetId: target.id,
      targetRole: target.role,
      targetEmail: target.email,
      tenantId,
    },
    "info"
  );
  await setImpersonationCookie(actor.id, target.id);
  return NextResponse.json({ success: true });
}

export async function DELETE() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  await clearImpersonationCookie();
  return NextResponse.json({ success: true });
}
