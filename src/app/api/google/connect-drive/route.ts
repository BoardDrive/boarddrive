import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { auth, signIn } from "@/lib/auth";
import { requireAuth } from "@/lib/api-auth";
import { getTenantSlug } from "@/lib/tenant";
import { LOGIN_TENANT_COOKIE, LOGIN_TENANT_COOKIE_MAX_AGE } from "@/lib/auth-tenant";
import { DRIVE_FILE_SCOPE } from "@/lib/google/drive-access";
import { safeCallbackPath } from "@/lib/safe-redirect";

// GET /api/google/connect-drive?returnTo=/{slug}/...
//
// Asks Google for the per-file Drive scope that ordinary sign-in no longer
// requests (see src/lib/google/drive-access.ts). It is a Google sign-in for
// the person already signed in — login_hint names them — so the signIn event
// in src/lib/auth.ts stores the new grant on their existing `accounts` row and
// Auth.js sends them back to `returnTo`.
export async function GET(req: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const { user } = result;

  // A fresh Google sign-in would re-authenticate as whoever holds the Google
  // account — the ACTOR during impersonation, and the platform admin has no
  // district Google account to grant anything to. Either way the grant would
  // land on the wrong row, and the caller would come straight back here.
  const session = await auth();
  if (session?.user?.impersonator || user.role === "PLATFORM_ADMIN") {
    return NextResponse.json(
      { error: "Connect Google Drive from your own account, not while acting as someone else." },
      { status: 403 }
    );
  }

  // Same-origin path only — never an open redirect. The shared check:
  // "/\evil.example" and "/%09/evil.example" got past the old leading-slash
  // test, and a browser follows both as "//evil.example".
  const returnTo = safeCallbackPath(req.nextUrl.searchParams.get("returnTo"), "/");

  // The Google callback authenticates against the tenant named by this
  // cookie, and the proxy only sets it on /{slug}/login and /{slug}/api/auth.
  // Without it the round trip fails closed (src/lib/auth-tenant.ts).
  const slug = await getTenantSlug();
  if (!slug) {
    return NextResponse.json({ error: "No district context" }, { status: 400 });
  }
  (await cookies()).set(LOGIN_TENANT_COOKIE, slug, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: LOGIN_TENANT_COOKIE_MAX_AGE,
  });

  // Throws Next's redirect to Google.
  await signIn(
    "google",
    { redirectTo: returnTo },
    {
      scope: `openid email profile ${DRIVE_FILE_SCOPE}`,
      // Keeps whatever was granted before, so the stored token covers both.
      include_granted_scopes: "true",
      access_type: "offline",
      // Google returns a refresh token only on a consent screen; without one
      // Drive access would lapse an hour after connecting.
      prompt: "consent",
      login_hint: user.email,
    }
  );
  console.error("[/api/google/connect-drive] signIn returned without redirecting");
  return NextResponse.json({ error: "Sign-in did not redirect" }, { status: 500 });
}
