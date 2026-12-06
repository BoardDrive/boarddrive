import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { cookies } from "next/headers";
import { HOME_DISTRICT_COOKIE } from "@/lib/auth-tenant";
import { platformSessionLanding } from "@/lib/platform-landing";
import { getTenantSlug, getTenantPlan } from "@/lib/tenant";
import { featureEnabled } from "@/lib/features-server";
import { proEnabled } from "@/lib/config";
import type { Role } from "@/lib/types";
import PoliciesClient from "./policies-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Library — BoardDrive" };

/**
 * The board policy library: ask a question in plain English, get an answer
 * grounded in the district's own adopted policies with citations that open the
 * source PDF at the cited page.
 *
 * Readable by every signed-in member; only a SUPERUSER can add or remove
 * documents. READER is excluded here for the same reason it is from the
 * dashboard — that role exposes the published archive and nothing else.
 */
export default async function PoliciesPage() {
  const [session, tenantSlug] = await Promise.all([auth(), getTenantSlug()]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  if (!session?.user) {
    redirect(`${prefix}/login`);
  }
  if (session.user.role === "PLATFORM_ADMIN" && !tenantSlug) {
    redirect(platformSessionLanding((await cookies()).get(HOME_DISTRICT_COOKIE)?.value));
  }
  if (session.user.role === "READER") {
    redirect(`${prefix}/archive`);
  }

  // Pro-only AND switched on for this district, matching the sidebar entry and
  // every /api/policies route. Checked here so a district with the Library off
  // never renders a page whose every fetch would 403.
  if (!proEnabled(await getTenantPlan())) {
    redirect(`${prefix}/dashboard`);
  }
  if (!(await featureEnabled("libraryEnabled"))) {
    redirect(`${prefix}/dashboard`);
  }

  return <PoliciesClient role={(session.user.role ?? "PUBLIC") as Role} />;
}
