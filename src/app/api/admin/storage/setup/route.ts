import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { attachHostedStorage } from "@/lib/storage/attach-hosted-storage";
import { singleNeonProjectMode } from "@/lib/db/single-project";

/**
 * POST /api/admin/storage/setup — a district superuser sets up file storage
 * from Settings → Files, on a district's own copy (single-project mode) only.
 *
 * Body (optional): { neonApiKey }. The same path as "Set up file storage" on
 * /platform/tenants (`attachHostedStorage`). Letting a superuser paste the key
 * gives them nothing they did not have: the key is accepted only if it can
 * already see the Neon project this install runs on, i.e. whoever pastes it
 * already controls the whole install. On the hosted product (many districts on
 * one platform) this stays the platform admin's job and the route refuses.
 */
export async function POST(request: Request) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  if (!singleNeonProjectMode()) {
    return NextResponse.json(
      { error: "File storage is set up by the platform administrator." },
      { status: 403 }
    );
  }
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  const body = (await request.json().catch(() => null)) as { neonApiKey?: unknown } | null;
  const neonApiKey = body?.neonApiKey;
  if (neonApiKey !== undefined && (typeof neonApiKey !== "string" || neonApiKey.trim().length === 0)) {
    return NextResponse.json({ error: "neonApiKey must be a non-empty string." }, { status: 400 });
  }
  try {
    const result = await attachHostedStorage(tenantId, neonApiKey === undefined ? {} : { neonApiKey });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    console.log(`[/api/admin/storage/setup] file storage set up for ${tenantId} by ${auth.user.id}`);
    return NextResponse.json({ status: "success" });
  } catch (err) {
    console.error("[/api/admin/storage/setup] failed:", err);
    const detail = err instanceof Error ? err.message.slice(0, 300) : "unknown error";
    return NextResponse.json({ error: `Could not set up file storage: ${detail}` }, { status: 502 });
  }
}
