import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import {
  HOSTED_STORAGE_WARN_BYTES,
  HOSTED_STORAGE_WATCH_BYTES,
  hostedStorageBytes,
  hostedStorageLevel,
} from "@/lib/storage/usage";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;
  const { tenantId } = await params;
  try {
    const usage = await hostedStorageBytes(tenantId);
    return NextResponse.json({
      data: {
        ...usage,
        level: hostedStorageLevel(usage.totalBytes),
        warnBytes: HOSTED_STORAGE_WARN_BYTES,
        watchBytes: HOSTED_STORAGE_WATCH_BYTES,
      },
    });
  } catch (err) {
    console.error(`[/api/admin/tenants/${tenantId}/storage-usage] failed:`, err);
    return NextResponse.json({ error: "Could not load hosted storage usage" }, { status: 500 });
  }
}
