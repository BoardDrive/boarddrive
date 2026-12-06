import { readJson } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { tourCompletions } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";

// GET /api/tours?tourId=dashboard
// Returns { completed: boolean } for the given tour
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ completed: false });
  }

  const tourId = req.nextUrl.searchParams.get("tourId");
  if (!tourId) {
    return NextResponse.json({ error: "tourId required" }, { status: 400 });
  }

  // Tours are called from client-side without a tenant slug prefix, so the
  // request headers carry no tenant. Use the tenantId cached in the JWT
  // instead — it is always correct for the user's active tenant.
  //
  // No tenant at all means a platform-admin session (env-only identity, no
  // row in any district DB) reading a public district page. There is nowhere
  // to record a completion for them, so report the tour as done rather than
  // "not yet": answering false replays the same tour on every single visit,
  // and dismissing it can never stick. The manual "start-tour" trigger is
  // unaffected — it bypasses the completion check.
  const tenantId = session.user.tenantId ?? null;
  if (!tenantId) {
    return NextResponse.json({ completed: true });
  }

  const db = await getTenantDb(tenantId);
  const row = await db.query.tourCompletions.findFirst({
    where: and(
      eq(tourCompletions.userId, session.user.id),
      eq(tourCompletions.tourId, tourId)
    ),
  });

  return NextResponse.json({ completed: !!row });
}

// POST /api/tours { tourId: "dashboard" }
// Marks a tour as completed for the current user
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const bodyResult = await readJson(req);
  if ("response" in bodyResult) return bodyResult.response;
  const { tourId } = bodyResult.body;
  if (!tourId) {
    return NextResponse.json({ error: "tourId required" }, { status: 400 });
  }

  // Use tenantId from JWT — see GET comment above. A tenantless session has no
  // tenant DB to write to; GET already reports its tours complete, so this is a
  // no-op rather than an error the client would surface as a failed dismissal.
  const tenantId = session.user.tenantId ?? null;
  if (!tenantId) {
    return NextResponse.json({ ok: true, stored: false });
  }

  const db = await getTenantDb(tenantId);
  await db
    .insert(tourCompletions)
    .values({ userId: session.user.id, tourId })
    .onConflictDoNothing();

  return NextResponse.json({ ok: true });
}
