import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getTenantSlug, getTenantId, getTenantPlan } from "@/lib/tenant";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import { proEnabled } from "@/lib/config";
import { Role } from "@/lib/types";
import { filterTopicsForUser } from "@/lib/help/registry-server";
import HelpClient from "./help-client";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Help — BoardDrive" };

/**
 * The help centre: the corpus rendered as a searchable FAQ.
 *
 * Deliberately has no plan gate. This is what DEFAULT-plan and open-source
 * deployments get in place of the AI ask box, so it must work everywhere.
 * Filtering happens server-side via the same filterTopicsForUser() the ask
 * route uses, so a user can never read about a control they cannot see.
 */
export default async function HelpPage() {
  const [session, tenantSlug] = await Promise.all([auth(), getTenantSlug()]);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  if (!session?.user) {
    redirect(`${prefix}/login`);
  }

  const role = (session.user.role ?? "PUBLIC") as Role;
  const tenantId = await getTenantId().catch(() => null);
  const [tools, plan] = await Promise.all([
    getToolsVisibilityConfig(tenantId),
    getTenantPlan(),
  ]);

  const topics = await filterTopicsForUser({
    role,
    isProEnabled: proEnabled(plan),
    tools,
  });

  return <HelpClient topics={topics} prefix={prefix} role={role} />;
}
