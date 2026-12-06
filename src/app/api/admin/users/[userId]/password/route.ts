import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { evictCachedMembership } from "@/lib/membership-cache";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { isPlatformAdminShadowId } from "@/lib/platform-admin";
import { canSetUserPassword } from "@/lib/permissions";
import { newPasswordProblem } from "@/lib/passwords";
import { hashNewPassword } from "@/lib/passwords-server";
import type { Role } from "@/lib/types";

/**
 * PUT /api/admin/users/[userId]/password — a superuser sets or resets someone's
 * password from Settings → Users.
 *
 * The person is asked to choose their own at their next sign-in
 * (`mustChangePassword`), and every session they already have ends
 * (`passwordChangedAt`): the old password, a Google session and an emailed
 * link alike. Who may set whose is `canSetUserPassword` (never a peer
 * superuser's). Your own goes through /api/account/password, which asks for
 * the current one.
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const { user: actor } = result;
  const { userId } = await params;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const password = (bodyResult.body as { password?: unknown }).password;
  const problem = newPasswordProblem(password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  if (userId === actor.id) {
    return NextResponse.json(
      { error: "Change your own password from your account menu." },
      { status: 400 }
    );
  }
  if (isPlatformAdminShadowId(userId)) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const db = await getTenantDb();
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

  if (!canSetUserPassword(actor.role, target.role as Role | null)) {
    return NextResponse.json(
      { error: "Only a platform admin can set another superuser's password." },
      { status: 403 }
    );
  }

  await db
    .update(users)
    .set({
      passwordHash: await hashNewPassword(password as string),
      mustChangePassword: true,
      passwordChangedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
  if (actor.tenantId) evictCachedMembership(actor.tenantId, userId);

  console.log(`[/api/admin/users/password] ${actor.id} set the password of ${userId}`);
  return NextResponse.json({ ok: true });
}
