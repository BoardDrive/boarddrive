import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { migrateDriveBatch, validateHostedForMigrate } from "@/lib/storage/migrate-to-hosted";
import { missingTenantResponse } from "@/lib/storage/tenant";

/**
 * Copy this district's Drive-backed files into private hosted storage and
 * point new uploads there.
 *
 * No `driveConnectDenial(plan)`, unlike its counterpart, and the asymmetry is
 * the point rather than an omission — see src/lib/drive-connect-gate.test.ts,
 * which enumerates the routes that CONNECT a district to a Shared Drive. This
 * one only ever moves in the other direction: it claims no drive, stores no
 * root folder, and leaves `driveRootFolderId` untouched. A FREE district that
 * was downgraded from DEFAULT is precisely who needs it — their files are
 * stranded in a Drive their plan no longer entitles them to connect, and a
 * plan gate here would be the one that strands them.
 */
// A batch is up to 8 files, each a Drive download (or a Workspace export,
// which is slower) followed by a hosted upload. The default serverless limit
// is not generous enough for that on large PDFs; the client re-POSTs until
// `remaining` reaches zero, so a timeout costs one batch rather than the run.
export const maxDuration = 60;

export async function POST() {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  const invalid = await validateHostedForMigrate(tenantId);
  if (invalid) {
    return NextResponse.json({ error: invalid }, { status: 400 });
  }

  try {
    const result = await migrateDriveBatch(tenantId);
    return NextResponse.json({ data: result });
  } catch (err) {
    console.error("[/api/admin/storage/migrate-to-hosted] failed:", err);
    const message = err instanceof Error ? err.message : "Migration failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
