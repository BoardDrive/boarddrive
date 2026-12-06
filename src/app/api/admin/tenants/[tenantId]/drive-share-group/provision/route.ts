import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";
import { provisionTenantShareGroupOnly } from "@/lib/google/tenant-service-account-provisioning";

/**
 * POST /api/admin/tenants/[tenantId]/drive-share-group/provision
 *
 * Create the Workspace share group for a district that already has a service
 * account but was provisioned before share groups existed (or group step failed).
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;

  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true, slug: true },
  });
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  try {
    await provisionTenantShareGroupOnly(tenantId, tenant.slug);
  } catch (e) {
    console.error("[/api/admin/tenants/drive-share-group/provision] failed:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not create the share group." },
      { status: 502 }
    );
  }

  return NextResponse.json({ serviceAccount: await getServiceAccountInfo(tenantId) });
}
