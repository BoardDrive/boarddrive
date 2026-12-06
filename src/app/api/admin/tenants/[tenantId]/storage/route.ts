import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { attachHostedStorage, hostedStorageStatus } from "@/lib/storage/attach-hosted-storage";

/**
 * A district's hosted file storage: whether it has any, and (POST) set it up
 * after the fact — the normal order on a self-hosted install, where the
 * district exists before the Neon API key does.
 */

// GET /api/admin/tenants/[tenantId]/storage - has storage? could it get some?
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;
  const { tenantId } = await params;
  try {
    const status = await hostedStorageStatus(tenantId);
    if (!status) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
    return NextResponse.json({ data: status });
  } catch (err) {
    console.error("[/api/admin/tenants/[tenantId]/storage] status failed:", err);
    return NextResponse.json({ error: "Could not read file storage status." }, { status: 500 });
  }
}

// POST /api/admin/tenants/[tenantId]/storage - provision storage for a district without any.
// Body (optional): { neonApiKey } — a single-project install's pasted key, checked and saved first.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;
  const { tenantId } = await params;
  const body = (await request.json().catch(() => null)) as { neonApiKey?: unknown } | null;
  const neonApiKey = body?.neonApiKey;
  if (neonApiKey !== undefined && (typeof neonApiKey !== "string" || neonApiKey.trim().length === 0)) {
    return NextResponse.json({ error: "neonApiKey must be a non-empty string." }, { status: 400 });
  }
  try {
    const result = await attachHostedStorage(tenantId, neonApiKey === undefined ? {} : { neonApiKey });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ status: "success" });
  } catch (err) {
    console.error("[/api/admin/tenants/[tenantId]/storage] provisioning failed:", err);
    const detail = err instanceof Error ? err.message.slice(0, 300) : "unknown error";
    return NextResponse.json({ error: `Could not set up file storage: ${detail}` }, { status: 502 });
  }
}
