import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isMultiTenant } from "@/lib/deployment";
import { getTenantSlug } from "@/lib/tenant";
import { publicHomeUrl } from "@/lib/platform-login";
import { cookies } from "next/headers";
import { HOME_DISTRICT_COOKIE } from "@/lib/auth-tenant";
import { platformSessionLanding } from "@/lib/platform-landing";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

// Landing page — redirects based on deployment mode:
// Multi-tenant: authenticated → their dashboard (or /platform/tenants for
//   PLATFORM_ADMIN), everyone else → PUBLIC_HOME_URL when set, else the
//   neutral landing below
// Single-tenant: authenticated → /{slug}/dashboard, public → /{slug}/archive
//
// Authenticated users are routed directly to their destination here rather than
// bouncing through /login → /auth/redirect, which would show 3 URL-bar jumps.
//
// Nothing here routes to the platform-admin login: the operator reaches that by
// typing PLATFORM_LOGIN_PATH. When no tenant can be identified this IS the base
// URL, so it renders rather than redirecting to itself.
export default async function Home() {
  const session = await auth();

  if (isMultiTenant()) {
    if (session?.user) {
      // The district this browser last used, not /platform: the platform UI
      // is reached by going there (src/lib/platform-landing.ts).
      if (session.user.role === "PLATFORM_ADMIN") {
        redirect(platformSessionLanding((await cookies()).get(HOME_DISTRICT_COOKIE)?.value));
      }
      if (session.user.tenantSlug) {
        redirect(`/${session.user.tenantSlug}/dashboard`);
      }
      // Signed in with no district. Self-serve signup exists now, but this
      // session belongs to a Google account with no district row — sending
      // them to /signup would be right for a stranger and wrong for someone
      // whose district was just deleted or renamed. The neutral landing says
      // the one useful thing either way.
    }
    const marketing = publicHomeUrl();
    if (marketing) redirect(marketing);
    return <NoTenantLanding />;
  }

  const slug = await getTenantSlug().catch(() => null);
  if (!slug) {
    const marketing = publicHomeUrl();
    if (marketing) redirect(marketing);
    return <NoTenantLanding />;
  }

  if (session) {
    redirect(`/${slug}/dashboard`);
  } else {
    redirect(`/${slug}/archive`);
  }
}

/**
 * Terminal page for "no district in this request". Deliberately says nothing
 * about districts that exist or how an operator signs in — a stranger at the
 * bare domain learns only that they need a link, or that they can start a
 * district of their own.
 */
function NoTenantLanding() {
  return (
    <div
      className="min-h-[80vh] flex items-center justify-center px-4"
      style={{ background: "var(--surface-warm)" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-8 text-center"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <h1
          className="font-semibold"
          style={{ color: "var(--text)", fontSize: "1.125rem" }}
        >
          BoardDrive
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          Use your district&rsquo;s agenda link to sign in. If you don&rsquo;t have one,
          ask your district administrator.
        </p>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- /signup is not the /{slug} page in src/app/[tenant] the rule mistakes it for. */}
        <a
          href="/signup"
          className="mt-6 block w-full px-5 py-3 rounded-xl font-medium transition-all duration-200 hover:shadow-lg"
          style={{ background: "var(--primary-900)", color: "#fff", fontSize: "0.9375rem" }}
        >
          Start a free trial for your district
        </a>
        <Link
          href="/demo"
          className="mt-3 block w-full px-5 py-3 rounded-xl font-medium transition-all duration-200"
          style={{
            background: "transparent",
            color: "var(--primary-900)",
            fontSize: "0.9375rem",
            border: "1px solid var(--border)",
          }}
        >
          Try the demo
        </Link>
      </div>
    </div>
  );
}
