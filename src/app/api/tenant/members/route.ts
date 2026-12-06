import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { asc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";

// GET /api/tenant/members
// Lists members of the caller's tenant, for the item-owner reassign dropdown.
// Gated to ADMIN and above (PLATFORM_ADMIN/SUPERUSER pass automatically).
export async function GET() {
  const result = await requireRole("ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      image: users.image,
    })
    .from(users)
    .orderBy(asc(users.name));

  return NextResponse.json({ data: rows });
}
