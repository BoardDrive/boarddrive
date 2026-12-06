import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { users, loginHistory } from "@/lib/db/schema";
import { asc, eq, ne, or, max, sql } from "drizzle-orm";
import type { Role } from "@/lib/types";
import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import { canSetUserPassword } from "@/lib/permissions";
import { newPasswordProblem } from "@/lib/passwords";
import { hashNewPassword } from "@/lib/passwords-server";

export async function GET() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();

  const lastLoginSq = db
    .select({ userId: loginHistory.userId, lastLoginAt: max(loginHistory.loginAt).as("last_login_at") })
    .from(loginHistory)
    .groupBy(loginHistory.userId)
    .as("last_login");

  // The platform admin's shadow row is an FK anchor for createdBy-style
  // columns, not a real district account — it never appears in this list.
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      secondaryEmail: users.secondaryEmail,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
      lastLoginAt: lastLoginSq.lastLoginAt,
      lastSeenAt: users.lastSeenAt,
      hasPassword: sql<boolean>`${users.passwordHash} is not null`,
    })
    .from(users)
    .leftJoin(lastLoginSq, eq(lastLoginSq.userId, users.id))
    .where(ne(users.id, PLATFORM_ADMIN_USER_ID))
    .orderBy(asc(users.name));

  return NextResponse.json({ data: rows });
}

const VALID_ROLES: Role[] = ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "READER", "PUBLIC"];

export async function POST(request: Request) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  // Resolve the tenant DB up front. Refusing early (before any insert) means a
  // caller with no tenant header can never create a user row in the wrong
  // database.
  let db: TenantDatabase;
  try {
    db = await getTenantDb();
  } catch {
    return NextResponse.json(
      { error: "No tenant context — create users from your tenant's /{slug}/admin/users URL." },
      { status: 400 }
    );
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { email, name, role, password } = body;

  if (!email || !name || !role) {
    return NextResponse.json({ error: "email, name, and role are required" }, { status: 400 });
  }
  if (!VALID_ROLES.includes(role)) {
    return NextResponse.json({ error: "Invalid role" }, { status: 400 });
  }
  // Optional starting password, for a district without email or Google
  // sign-in. Same ceiling as setting one later (`canSetUserPassword`): a
  // superuser cannot hand out a password for another superuser.
  const wantsPassword = password !== undefined && password !== null && password !== "";
  if (wantsPassword) {
    const problem = newPasswordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    if (!canSetUserPassword(result.user.role, role as Role)) {
      return NextResponse.json(
        { error: "Only a platform admin can give a superuser a password." },
        { status: 403 }
      );
    }
  }
  const normalizedEmail = String(email).toLowerCase().trim();

  // Check if user already exists (primary or secondary email). Membership IS
  // the existence of a users row in this tenant's database, and the UI path to
  // this endpoint is "invite a new user", not "re-add an existing one".
  const existing = await db.query.users.findFirst({
    where: or(eq(users.email, normalizedEmail), eq(users.secondaryEmail, normalizedEmail)),
  });
  if (existing) {
    return NextResponse.json(
      { error: "A user account with this email already exists." },
      { status: 409 }
    );
  }

  const [newUser] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      name: String(name).trim(),
      emailVerified: null,
      role: role as Role,
      ...(wantsPassword
        ? { passwordHash: await hashNewPassword(password as string), mustChangePassword: true }
        : {}),
    })
    .returning();

  return NextResponse.json(
    {
      data: {
        id: newUser.id,
        email: newUser.email,
        secondaryEmail: newUser.secondaryEmail,
        name: newUser.name,
        role: newUser.role,
        createdAt: newUser.createdAt,
      },
    },
    { status: 201 }
  );
}
