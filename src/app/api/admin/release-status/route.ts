import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { releaseStatus } from "@/lib/release-check";

/**
 * GET /api/admin/release-status — is a newer public BoardDrive release out than
 * the one this copy runs? Superusers (and the platform admin) only; it drives
 * the "update available" notice. On the hosted service (no release recorded)
 * it answers `{ selfHosted: false }` without calling GitHub.
 */
export async function GET() {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  try {
    return NextResponse.json(await releaseStatus());
  } catch (err) {
    console.error("[/api/admin/release-status] failed:", err);
    return NextResponse.json({ error: "Could not check for updates" }, { status: 500 });
  }
}
