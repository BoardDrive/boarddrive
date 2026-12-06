import { NextRequest, NextResponse } from "next/server";
import { requirePlatformAdmin } from "../route";
import { platformProjectId, convertTenantToFederation } from "@/lib/google/tenant-service-account-provisioning";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";
import { clearSettingsCache } from "@/lib/settings";

/**
 * Convert one district's Drive service account from a stored key to keyless
 * workload identity federation.
 *
 * The CLI equivalent, `scripts/backfill-drive-federation.ts`, cannot run
 * against production from a developer's machine: `DATABASE_URL` and
 * `TENANT_DB_CRED_KEY` are Vercel "Sensitive" env vars, which are write-only —
 * `vercel env pull` and the dashboard never return their real values, by
 * design. This route is the only way to run the conversion against the real
 * control DB: inside the deployed app, where those vars work at runtime.
 *
 * Same logic either way — `convertTenantToFederation()` in
 * tenant-service-account-provisioning.ts — grant → flip → prove → roll back
 * on failure. See docs/vercel-oidc-google-plan.md §5 Phase 3 for why that
 * order matters.
 *
 * PLATFORM_ADMIN only, same as every other write to this column. Key
 * deletion (`--delete-keys` on the CLI) deliberately has no route here: it is
 * meant to run as a separate, later, fleet-wide sweep once federation has
 * served real traffic for a while, not as a one-click follow-up to
 * conversion — see the CLI script's own doc comment.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;
  const ctx = await requirePlatformAdmin(tenantId);
  if ("response" in ctx) return ctx.response;

  let projectId: string;
  try {
    projectId = await platformProjectId();
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "No GCP project configured" },
      { status: 409 }
    );
  }

  let result;
  try {
    result = await convertTenantToFederation(projectId, tenantId);
  } catch (e) {
    // convertTenantToFederation has already rolled ctx.tenant back to its
    // working key before throwing — this district's Drive traffic is
    // unaffected by the failure.
    console.error(
      `[/api/admin/tenants/drive-service-account/federate] ${ctx.tenant.slug} rolled back:`,
      e
    );
    return NextResponse.json(
      {
        error:
          "Conversion failed and was rolled back — this district is still on its working key: " +
          (e instanceof Error ? e.message : "unknown error"),
      },
      { status: 502 }
    );
  }

  if (result.outcome === "skipped") {
    return NextResponse.json(
      { status: "skipped", reason: result.reason, serviceAccount: await getServiceAccountInfo(tenantId) },
      { status: 409 }
    );
  }

  clearSettingsCache();
  // serviceAccount included so the admin panel can setInfo() directly from
  // this response, the same way PUT/rotate/provision already do, rather than
  // needing a special-cased refetch just for this one route.
  return NextResponse.json({
    status: "converted",
    clientEmail: result.clientEmail,
    proven: result.proven,
    note: result.note ?? null,
    serviceAccount: await getServiceAccountInfo(tenantId),
  });
}
