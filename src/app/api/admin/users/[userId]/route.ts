import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { evictCachedMembership } from "@/lib/membership-cache";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { and, count, eq, ne, or } from "drizzle-orm";
import { PLATFORM_ADMIN_USER_ID, isPlatformAdminShadowId } from "@/lib/platform-admin";
import type { Role } from "@/lib/types";
import { canEditUserEmails } from "@/lib/permissions";

/**
 * Drop this user's cached membership so the change is not waited out on THIS
 * instance. Only this one — there is no cross-instance channel — so the real
 * bound stays MEMBERSHIP_CACHE_TTL_MS. See @/lib/membership-cache.
 */
function forgetMembershipFor(tenantId: string | null, userId: string): void {
  if (tenantId) evictCachedMembership(tenantId, userId);
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const { userId } = await params;
  if (isPlatformAdminShadowId(userId)) {
    return NextResponse.json({ error: "This is a system account and cannot be edited." }, { status: 400 });
  }
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const forgetMembership = (id: string) =>
    forgetMembershipFor(result.user.tenantId, id);

  const db = await getTenantDb();

  // Email / secondaryEmail update
  if (body.email !== undefined || body.secondaryEmail !== undefined) {
    const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

    // A sign-in link goes to whatever address is on the row, so rewriting a
    // peer superuser's address is a takeover of their account. Same ceiling as
    // impersonation and the "copy" magic link — see canEditUserEmails.
    if (!canEditUserEmails(result.user, target)) {
      return NextResponse.json(
        { error: "You cannot change the email of a user with equal or higher privileges" },
        { status: 403 }
      );
    }

    const updates: { email?: string; secondaryEmail?: string | null; updatedAt: Date } = { updatedAt: new Date() };

    if (body.email !== undefined) {
      const newEmail = String(body.email).toLowerCase().trim();
      if (!newEmail) return NextResponse.json({ error: "Email cannot be empty" }, { status: 400 });
      // Check uniqueness across primary and secondary emails (excluding this user)
      const conflict = await db.query.users.findFirst({
        where: or(eq(users.email, newEmail), eq(users.secondaryEmail, newEmail)),
      });
      if (conflict && conflict.id !== userId) {
        return NextResponse.json({ error: "That email is already in use by another account" }, { status: 409 });
      }
      updates.email = newEmail;
    }

    if (body.secondaryEmail !== undefined) {
      const sec = body.secondaryEmail ? String(body.secondaryEmail).toLowerCase().trim() : null;
      if (sec) {
        const conflict = await db.query.users.findFirst({
          where: or(eq(users.email, sec), eq(users.secondaryEmail, sec)),
        });
        if (conflict && conflict.id !== userId) {
          return NextResponse.json({ error: "That email is already in use by another account" }, { status: 409 });
        }
      }
      updates.secondaryEmail = sec || null;
    }

    const [updated] = await db.update(users).set(updates).where(eq(users.id, userId)).returning();
    if (!updated) return NextResponse.json({ error: "User not found" }, { status: 404 });
    forgetMembership(userId);
    return NextResponse.json({ data: { email: updated.email, secondaryEmail: updated.secondaryEmail } });
  }

  // Role update
  if (!body.role || !["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER"].includes(body.role)) {
    return NextResponse.json({ error: "Invalid role" }, { status: 400 });
  }
  if (userId === result.user.id) {
    return NextResponse.json({ error: "You cannot change your own role" }, { status: 400 });
  }

  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

  if (body.role !== "SUPERUSER" && target.role === "SUPERUSER") {
    // Exclude the platform-admin shadow row — it can't sign in, so it
    // doesn't count as a usable superuser for this safeguard.
    const [{ value: superuserCount }] = await db
      .select({ value: count() })
      .from(users)
      .where(and(eq(users.role, "SUPERUSER"), ne(users.id, PLATFORM_ADMIN_USER_ID)));
    if (superuserCount <= 1) {
      return NextResponse.json({ error: "Cannot remove the last superuser" }, { status: 400 });
    }
  }

  const [updated] = await db
    .update(users)
    .set({ role: body.role as Role, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();

  if (!updated) return NextResponse.json({ error: "User not found" }, { status: 404 });
  forgetMembership(userId);

  return NextResponse.json({
    data: {
      id: updated.id,
      email: updated.email,
      secondaryEmail: updated.secondaryEmail,
      name: updated.name,
      role: updated.role,
      createdAt: updated.createdAt,
    },
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const { userId } = await params;

  if (result.user.id === userId) {
    return NextResponse.json({ error: "You cannot delete your own account" }, { status: 400 });
  }
  if (isPlatformAdminShadowId(userId)) {
    return NextResponse.json({ error: "This is a system account and cannot be deleted." }, { status: 400 });
  }

  const isPlatformAdmin = result.user.role === "PLATFORM_ADMIN";
  const forgetMembership = (id: string) =>
    forgetMembershipFor(result.user.tenantId, id);
  const db = await getTenantDb();

  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

  if (target.role === "SUPERUSER" && !isPlatformAdmin) {
    // Exclude the platform-admin shadow row — it can't sign in, so it
    // doesn't count as a usable superuser for this safeguard.
    const [{ value: superuserCount }] = await db
      .select({ value: count() })
      .from(users)
      .where(and(eq(users.role, "SUPERUSER"), ne(users.id, PLATFORM_ADMIN_USER_ID)));
    if (superuserCount <= 1) {
      return NextResponse.json({ error: "Cannot delete the last superuser" }, { status: 400 });
    }
  }

  // Membership IS the users row in this tenant's database — deleting it
  // removes the member. Tenant deletion itself is handled by
  // /api/admin/tenants in the control DB, not here.
  await db.delete(users).where(eq(users.id, userId));
  forgetMembership(userId);

  return NextResponse.json({ success: true, tenantDeleted: false });
}
