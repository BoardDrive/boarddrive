import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { clearAuthCache } from "@/lib/google/credentials";
import { clearSettingsCache } from "@/lib/settings";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";
import { provisionTenantServiceAccount } from "@/lib/google/tenant-service-account-provisioning";

/**
 * POST /api/admin/tenants/[tenantId]/drive-service-account/provision
 *
 * Mint this district's dedicated Drive service account and key on demand,
 * doing by hand what tenant creation already attempts automatically.
 *
 * It exists because that automatic attempt is deliberately non-fatal: tenant
 * creation logs a provisioning failure and carries on, leaving the district on
 * the shared platform account. Before this route the only way back was pasting
 * a key from the GCP console — real work, for a step that had already been
 * automated and had merely failed once. The failure that prompted it was IAM's
 * own propagation delay (see KEY_RETRY_DELAYS_MS), which is now retried
 * through, but a 403 on the IAM grants or any future transient leaves the same
 * gap, and a retry button costs almost nothing.
 *
 * Reuses an existing GCP account of the same name rather than minting a second
 * one (the 409 path in provisionTenantServiceAccount) — the common case here
 * is precisely "the account was created but the key wasn't".
 *
 * Refuses when the district already HAS a stored key, so a mis-click can't
 * silently swap a working credential for a new one and strand Drive access
 * that depended on the old address. Removing the existing one first is the
 * deliberate path.
 *
 * PLATFORM_ADMIN only, for the same reason as the rest of this family: it
 * writes `tenants.drive_service_account`, and it spends the platform's own GCP
 * quota.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;

  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true, slug: true },
  });
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const existing = await getServiceAccountInfo(tenantId);
  if (existing) {
    return NextResponse.json(
      {
        error:
          "This district already has a service account on record. Remove it first if you want to mint a new one.",
        serviceAccount: existing,
      },
      { status: 409 }
    );
  }

  try {
    await provisionTenantServiceAccount(tenantId, tenant.slug);
  } catch (e) {
    console.error("[/api/admin/tenants/provision] service account provisioning failed:", e);
    const status =
      (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status;
    return NextResponse.json(
      {
        error:
          status === 403
            ? "Google refused the request. The platform service account needs Service Account Creator and Service Account Key Admin on the GCP project."
            : e instanceof Error
              ? e.message
              : "Could not create the service account.",
      },
      { status: 502 }
    );
  }

  clearAuthCache();
  clearSettingsCache();

  // Stored unverified, exactly as the automatic path leaves it: verification
  // writes a probe file to the district's Drive root, which needs both a root
  // folder and this new address added to their Shared Drive.
  return NextResponse.json({ serviceAccount: await getServiceAccountInfo(tenantId) });
}
