import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import type { Role } from "@/lib/types";

// "Members" of a tenant are simply the rows in that tenant's own users table —
// there is no membership table in the database-per-tenant model.

// GET /api/admin/tenants/[tenantId]/members - List members of a tenant
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  let db;
  try {
    db = await getTenantDb(tenantId);
  } catch {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const rows = await db
    .select({
      id: users.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
    })
    .from(users);

  return NextResponse.json({ data: rows });
}

// POST /api/admin/tenants/[tenantId]/members - Add a user to a tenant
export async function POST(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { email, name, role = "STAFF", password } = body;

  if (!email?.trim()) {
    return NextResponse.json({ error: "Email is required." }, { status: 400 });
  }

  const ASSIGNABLE_ROLES: Role[] = ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER", "PUBLIC"];
  if (!ASSIGNABLE_ROLES.includes(role)) {
    return NextResponse.json({ error: "Invalid role." }, { status: 400 });
  }

  const normalizedEmail = String(email).trim().toLowerCase();

  let db;
  try {
    db = await getTenantDb(tenantId);
  } catch {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  // Each tenant DB has its own users table — the same email may exist in
  // other tenants independently, but only once within this tenant.
  const existingUser = await db.query.users.findFirst({
    where: eq(users.email, normalizedEmail),
  });

  if (existingUser) {
    return NextResponse.json(
      { error: "User is already a member of this district." },
      { status: 409 }
    );
  }

  const passwordHash = password
    ? await bcrypt.hash(String(password), 12)
    : undefined;
  const [newUser] = await db
    .insert(users)
    .values({
      email: normalizedEmail,
      name: name?.trim() || normalizedEmail.split("@")[0],
      emailVerified: null,
      role: role as Role,
      ...(passwordHash ? { passwordHash, mustChangePassword: true } : {}),
    })
    .returning();

  return NextResponse.json(
    {
      data: {
        id: newUser.id,
        userId: newUser.id,
        email: newUser.email,
        name: newUser.name,
        role: newUser.role,
        createdAt: newUser.createdAt,
      },
    },
    { status: 201 }
  );
}
