import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";

// GET /api/warm — sent by <ReturnWarmup /> when a signed-in user comes back
// to an idle tab, so the cold start is paid before their click instead of
// during it. Answering at all warms the serverless instance; the auth check
// warms the session and membership path; the `select 1` wakes the district's
// Neon compute if it has suspended and opens a pooled connection.
//
// Authenticated so an anonymous caller cannot keep a district's database
// awake. Nothing is returned: the request is the point.
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // A platform admin on /platform has no district to wake.
  if (result.user.tenantId) {
    try {
      const db = await getTenantDb();
      await db.execute(sql`select 1`);
    } catch (err) {
      console.error("[/api/warm] tenant DB ping failed:", err);
      return NextResponse.json({ error: "Warm-up failed" }, { status: 503 });
    }
  }

  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
