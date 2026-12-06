import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { eq } from "drizzle-orm";
import { migrateOneTenant } from "@/lib/db/migrate-fleet";

// POST /api/admin/tenants/[tenantId]/migrate - Retry a tenant's schema migration
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
  });
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const ok = await migrateOneTenant(tenant.id, tenant.slug);
  if (!ok) {
    return NextResponse.json(
      { error: "Migration failed — see lastMigrationError on the tenant." },
      { status: 500 }
    );
  }
  return NextResponse.json({ status: "success" });
}
