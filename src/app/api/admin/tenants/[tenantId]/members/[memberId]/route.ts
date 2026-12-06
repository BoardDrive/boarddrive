import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { evictCachedMembership } from "@/lib/membership-cache";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import type { Role } from "@/lib/types";

const ASSIGNABLE_ROLES: Role[] = ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "PUBLIC"];

// memberId is the user's id inside the tenant's own database.

// PUT /api/admin/tenants/[tenantId]/members/[memberId] - Update member role
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ tenantId: string; memberId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId, memberId } = await params;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;

  if (!body.role || !ASSIGNABLE_ROLES.includes(body.role)) {
    return NextResponse.json({ error: "Invalid role." }, { status: 400 });
  }

  let db;
  try {
    db = await getTenantDb(tenantId);
  } catch {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const [updated] = await db
    .update(users)
    .set({ role: body.role as Role, updatedAt: new Date() })
    .where(eq(users.id, memberId))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }
  // This instance stops waiting out the change; the TTL still bounds the rest.
  evictCachedMembership(tenantId, memberId);

  // Project the same allowlist the sibling POST returns. `.returning()` hands
  // back the whole users row, `passwordHash` included — a platform admin is
  // trusted, but the bcrypt hash has no business in a browser, a HAR file or a
  // proxy log.
  return NextResponse.json({
    data: {
      id: updated.id,
      userId: updated.id,
      email: updated.email,
      name: updated.name,
      role: updated.role,
      createdAt: updated.createdAt,
    },
  });
}

// DELETE /api/admin/tenants/[tenantId]/members/[memberId] - Remove member
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string; memberId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId, memberId } = await params;

  let db;
  try {
    db = await getTenantDb(tenantId);
  } catch {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const [deleted] = await db
    .delete(users)
    .where(eq(users.id, memberId))
    .returning({ id: users.id });

  if (!deleted) {
    return NextResponse.json({ error: "Member not found." }, { status: 404 });
  }
  evictCachedMembership(tenantId, memberId);

  return NextResponse.json({ success: true });
}
