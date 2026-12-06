import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { requireRole } from "@/lib/api-auth";
import { getTenantId, getTenantById } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { sendAdminMagicLink } from "@/ee";
import { magicLinkOrigin } from "@/lib/magic-link-origin";
import { logAuthEvent } from "@/lib/auth-log";

/**
 * Super-user-only: email a real sign-in link to the CALLER'S OWN session
 * address, to exercise the auth logging end to end. The body is ignored — there
 * is no recipient field, so this cannot be pointed at anyone else.
 *
 * `requireRole` also admits PLATFORM_ADMIN, and an impersonation overlay
 * replaces the session address with the person being acted as. Both are
 * refused here: the only address this will mail is the signed-in superuser's.
 *
 * `?malformed=1` mints the same real token but mangles it in the emailed URL,
 * so clicking it exercises the "token not found" path.
 */
export async function POST(request: Request) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  // A platform admin passes requireRole, but has no real member inbox here.
  if (result.user.role !== "SUPERUSER") {
    return NextResponse.json({ error: "Superusers only" }, { status: 403 });
  }
  // While impersonating, result.user.email is the target's address.
  const session = await auth();
  if (session?.user?.impersonator) {
    return NextResponse.json(
      { error: "Stop impersonating before sending a sign-in link" },
      { status: 403 }
    );
  }

  const gate = await requireFeature("magicLinkInvitesEnabled");
  if (gate) return gate;

  const tenantId = await getTenantId();
  const tenant = tenantId ? await getTenantById(tenantId) : null;
  const malformed = new URL(request.url).searchParams.get("malformed") === "1";
  const email = result.user.email.trim().toLowerCase();
  if (!email.includes("@")) {
    return NextResponse.json({ error: "This session has no email address" }, { status: 400 });
  }

  try {
    await sendAdminMagicLink({
      email,
      userName: result.user.name,
      districtName: tenant?.name ?? null,
      tenantSlug: tenant?.slug ?? null,
      tenantId: tenantId ?? undefined,
      origin: magicLinkOrigin(request, "email"),
      subject: malformed ? "[TEST] Malformed sign-in link" : "[TEST] Sign-in link",
      message: malformed
        ? "Auth logging test: the token in this link has been altered on purpose."
        : "Auth logging test: this is a real, working sign-in link.",
      mangleToken: malformed,
    });
  } catch (err) {
    console.error("[/api/admin/auth-test/send-self-link] failed:", err);
    logAuthEvent({
      event: "magic_link_self_send",
      outcome: "failure",
      reason: malformed ? "send_failed_malformed" : "send_failed",
      tenant: tenant?.slug ?? null,
      email,
    });
    return NextResponse.json({ error: "Failed to send" }, { status: 500 });
  }

  logAuthEvent({
    event: "magic_link_self_send",
    outcome: "success",
    reason: malformed ? "malformed" : "valid",
    provider: "resend",
    tenant: tenant?.slug ?? null,
    email,
  });
  return NextResponse.json({ success: true, email, malformed });
}
