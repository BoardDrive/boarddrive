import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq, or } from "drizzle-orm";
import { getTenantById } from "@/lib/tenant";
import { districtDoorFor } from "@/lib/platform-landing";
import { platformAdminEmail, PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";

/**
 * Open a district as the platform admin's OWN member account there.
 *
 * Answers the URL of that district's login page; the client goes there and the
 * operator signs in as their member row, which yields an ordinary district
 * session (`platformAddressAtDoor`: a district door where the address has a
 * row gives the member).
 *
 * It used to set a self-impersonation overlay instead: instant, but only eight
 * hours long and rebuilt from the tenant DB on every request, so it dropped
 * whenever it expired or a district database refused one read, and the session
 * underneath — PLATFORM_ADMIN, good for 45 days — took over and every district
 * page sent the operator to /platform. A real district session has neither
 * failure. The cost is one sign-in click.
 *
 * The member check stays, so a district with no row for the address answers
 * here with the fix ("add yourself under Members") instead of at a login page
 * that would hand back the platform session.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  // Nested impersonation is the same mistake here as on /platform/users: the
  // session must reflect the real operator, not an overlay.
  if (session.user.impersonator) {
    return NextResponse.json(
      { error: "Stop the current impersonation first" },
      { status: 400 }
    );
  }

  // The privilege decision comes from getAuthUser(), not the token, for the
  // same reason the impersonate route does it: the JWT's role is only
  // refreshed every ROLE_REFRESH_TTL_MS.
  const actor = await getAuthUser();
  if (!actor) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  if (actor.role !== "PLATFORM_ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const adminEmail = platformAdminEmail();
  if (!adminEmail) {
    return NextResponse.json(
      { error: "PLATFORM_ADMIN_EMAIL is not configured" },
      { status: 400 }
    );
  }

  const body = (await request.json().catch(() => null)) as { tenantId?: string } | null;
  const tenantId = body?.tenantId?.trim();
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId is required" }, { status: 400 });
  }

  let target;
  try {
    const db = await getTenantDb(tenantId);
    // The same match sign-in makes (auth.ts signIn): primary or secondary.
    target = await db.query.users.findFirst({
      where: or(eq(users.email, adminEmail), eq(users.secondaryEmail, adminEmail)),
    });
  } catch {
    return NextResponse.json({ error: "District not found" }, { status: 404 });
  }

  // The shadow row is an FK target, not a member — it exists in every tenant
  // and signing in "as" it would be acting as nobody. Its sentinel address
  // can't match adminEmail, so this is belt and braces.
  if (!target || target.id === PLATFORM_ADMIN_USER_ID) {
    return NextResponse.json(
      { error: `No member with ${adminEmail} in this district. Add yourself under Members first.` },
      { status: 404 }
    );
  }

  const tenant = await getTenantById(tenantId);
  if (!tenant) {
    return NextResponse.json({ error: "District not found" }, { status: 404 });
  }
  return NextResponse.json({
    url: districtDoorFor(tenant.slug, `/${tenant.slug}/dashboard`),
  });
}
