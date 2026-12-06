import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantContext } from "@/lib/tenant";
import { driveConnectDenial } from "@/lib/plan-limits";
import { migrateHostedBatch, validateDriveForMigrate } from "@/lib/storage/migrate-to-drive";
import { missingTenantResponse } from "@/lib/storage/tenant";

export async function POST() {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId) return missingTenantResponse();

  // "No Drive of its own" is one of the two rules that define FREE, and this is
  // the second half of connecting one: it flips fileWritesTo to "drive" and
  // starts copying the district's files there. PUT /api/settings blocks setting
  // driveRootFolderId on FREE, which made this route *incidentally* unreachable
  // — validateDriveForMigrate below fails without a root folder — but incidental
  // is not enforced. A district that connected a Drive on Default and then moved
  // to Free still has driveRootFolderId stored, and that check would pass.
  //
  // Checked BEFORE the validation for the same reason getPublicArchiveMode()
  // caps the stored mode by the plan on every read: a stored value from a
  // richer plan must not outlive the downgrade.
  const planDenial = await driveConnectDenial(plan);
  if (planDenial) return planDenial;

  const invalid = await validateDriveForMigrate(tenantId);
  if (invalid) {
    return NextResponse.json({ error: invalid }, { status: 400 });
  }

  try {
    const result = await migrateHostedBatch(tenantId);
    return NextResponse.json({ data: result });
  } catch (err) {
    console.error("[/api/admin/storage/migrate-to-drive] failed:", err);
    const message = err instanceof Error ? err.message : "Migration failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
