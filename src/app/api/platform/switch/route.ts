import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { auth } from "@/lib/auth";
import { LOGIN_TENANT_COOKIE } from "@/lib/auth-tenant";
import { resolvePlatformSwitch } from "@/lib/platform-switch";

/**
 * Unbind the browser from a district, immediately before the account menu's
 * "switch to platform admin" sign-in.
 *
 * `bd-login-tenant` is what scopes a sign-in to one district's database: while
 * it is set, the Auth.js config attaches that tenant's Drizzle adapter, and the
 * OAuth round trip links (or creates) a row there. A platform-admin sign-in
 * must not be bound to a district database — which is why the proxy clears this
 * cookie on the platform login door's rewrite. That menu switch is the same
 * sign-in started from inside a district, where the cookie may still be warm
 * from that district's login page, so it clears it the same way.
 *
 * This grants nothing. It clears one of the caller's own cookies and reports
 * which sign-in to draw; the identity is still established by Google or by
 * PLATFORM_ADMIN_PASSWORD_HASH in the sign-in that follows.
 */
export async function POST() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  // Same answer the nav rendered from, re-asked at click time: the session
  // may have changed since the shell resolved it.
  const method = await resolvePlatformSwitch({
    email: session.user.email,
    role: session.user.role,
    impersonatorEmail: session.user.impersonator?.email,
  });
  // "return" needs no sign-in — it ends an impersonation through
  // /api/platform/impersonate — so it has no business unbinding anything here.
  if (method !== "google" && method !== "password") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    (await cookies()).set(LOGIN_TENANT_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
  } catch (err) {
    // Fail closed rather than starting a sign-in that could still bind to the
    // district — the caller reports it and does not proceed.
    console.error("[/api/platform/switch] could not clear the login tenant cookie:", err);
    return NextResponse.json(
      { error: "Could not prepare the platform sign-in" },
      { status: 500 }
    );
  }

  return NextResponse.json({ method });
}
