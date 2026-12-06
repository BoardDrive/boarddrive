/**
 * The district's inbound agenda address.
 *
 * Separate from `GET /api/settings` because the address is derived rather than
 * stored: it combines the deployment's receiving domain (a platform setting)
 * with the district's slug and its own token, and reading it mints that token
 * on first use. A generic settings read should not have a write as a side
 * effect, and a district that never opens this page should not accumulate a
 * secret it never uses.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantId, getTenantSlug } from "@/lib/tenant";
import { getIntakeAddress } from "@/lib/agenda-intake/token";


export async function GET() {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const [tenantId, slug] = await Promise.all([getTenantId(), getTenantSlug()]);
  if (!tenantId || !slug) {
    return NextResponse.json({ error: "No district context" }, { status: 400 });
  }

  try {
    // Null when the deployment has no receiving domain configured — the page
    // says so rather than showing an address that cannot receive anything.
    const address = await getIntakeAddress(tenantId, slug);
    // Wrapped in `data`, like every route the client helper reads: `request()`
    // returns `json.data`, so a bare `{ address }` arrives as undefined and the
    // page reads "no receiving domain" for a district that has one.
    return NextResponse.json({ data: { address } });
  } catch (err) {
    console.error("[/api/settings/agenda-email] failed:", err);
    return NextResponse.json({ error: "Could not build the agenda email address" }, { status: 500 });
  }
}
