/**
 * /{slug} — the district's public archive. Hand-written, not generated.
 *
 * Unlike the generated mirrors around it, this path is still fronted by the
 * proxy: it sends a signed-in member to their dashboard, and the platform
 * admin's secret login path (PLATFORM_LOGIN_PATH) has the same shape as a
 * bare slug, which only the proxy can tell apart. The proxy lets it through
 * WITHOUT rewriting it to /archive, so it renders here, under the same root
 * layout as every other district page (see scripts/gen-tenant-routes.mjs).
 */
import type { ComponentType } from "react";
import ArchivePage from "@/app/(app)/archive/page";
import { guardTenantPage } from "@/lib/tenant-page-guard";

export const instant = false;

const Inner = ArchivePage as ComponentType<Record<string, unknown>>;

export default async function TenantHomePage(props: {
  params: Promise<{ tenant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ tenant }, query] = await Promise.all([props.params, props.searchParams]);
  await guardTenantPage(tenant, "/", query);
  return <Inner params={props.params} searchParams={props.searchParams} />;
}
