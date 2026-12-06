import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { getStorageStatus } from "@/lib/storage/migrate-to-drive";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { hostedStorageStatus } from "@/lib/storage/attach-hosted-storage";
import { singleNeonProjectMode } from "@/lib/db/single-project";

export async function GET() {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  const status = await getStorageStatus(tenantId);
  if (status.hostedStorageConfigured) return NextResponse.json({ data: status });

  // No hosted storage: say whether it can be set up, and whether from here.
  // Only a district's own copy (single-project mode) sets it up in district
  // Settings; on the hosted product it is the platform's job.
  let setup: { canProvision: boolean; needsKey: boolean; reason: string | null; here: boolean } | null = null;
  try {
    const s = await hostedStorageStatus(tenantId);
    if (s && !s.hasStorage) {
      setup = { canProvision: s.canProvision, needsKey: s.needsKey === true, reason: s.reason, here: singleNeonProjectMode() };
    }
  } catch (err) {
    console.error("[/api/admin/storage/status] setup status failed:", err);
  }
  return NextResponse.json({ data: { ...status, setup } });
}
