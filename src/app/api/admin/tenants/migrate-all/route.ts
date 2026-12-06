import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { migrateTenantFleet } from "@/lib/db/migrate-fleet";

// The fleet can take a while; this is awaited so the admin sees the outcome.
export const maxDuration = 300;

// POST /api/admin/tenants/migrate-all - Re-run the fleet migrator now
//
// Takes over the fleet lease rather than answering 409 while one is held: a
// holder frozen mid-run (Vercel, 2026-10-27) otherwise blocks this button for
// the lease's full ten minutes. Safe — see withFleetLease.
export async function POST() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const outcome = await migrateTenantFleet({ force: true, takeover: true });
  if (outcome === "in-progress") {
    return NextResponse.json({ error: "A fleet migration is already running. Try again shortly." }, { status: 409 });
  }
  if (outcome === "failed") {
    return NextResponse.json(
      { error: "One or more districts failed to migrate — see the error on each district below." },
      { status: 500 }
    );
  }
  return NextResponse.json({ status: "success", outcome });
}
