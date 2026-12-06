import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { isMultiTenant } from "@/lib/deployment";
import { tenantlessFallbackUrl } from "@/lib/platform-login";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Post-login redirect handler.
 * Reads the session to determine where to send the user:
 * - PLATFORM_ADMIN → /platform/tenants
 * - New Google sign-up (multi-tenant, no tenant yet) → /signup/complete
 * - Multi-tenant user with a tenant → /{slug}/dashboard
 * - Fallback → /dashboard
 */
export default async function AuthRedirectPage() {
  const session = await auth();

  if (!session?.user) {
    // No session to read a district from, and this handler has no slug in its
    // URL — the base URL is the only thing we can honestly send them to.
    redirect(tenantlessFallbackUrl());
  }

  if (session.user.role === "PLATFORM_ADMIN") {
    redirect("/platform/tenants");
  }

  if (!session.user.tenantSlug && isMultiTenant()) {
    redirect("/signup/complete");
  }

  if (session.user.tenantSlug) {
    redirect(`/${session.user.tenantSlug}/dashboard`);
  }

  redirect("/dashboard");
}
