import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { clearSettingsCache } from "@/lib/settings";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";
import { rotateTenantServiceAccountKey } from "@/lib/google/tenant-service-account-provisioning";

/**
 * POST /api/admin/tenants/[tenantId]/drive-service-account/rotate
 *
 * Issue a new key for this district's existing service account and retire the
 * old one, with nothing for the district to do.
 *
 * The address is what their Shared Drive grants membership to, and the address
 * does not change — so a rotation is invisible on their side. No email, no
 * "please add this account", no window where their uploads fail. That is the
 * whole point of doing it this way rather than minting a fresh account.
 *
 * Either the district ends up on a new, proven key, or on the key they started
 * with. `rotateTenantServiceAccountKey` rolls back rather than leaving them on
 * an unproven credential, because an unproven one means falling back to the
 * shared platform account — which for a converted district is an account that
 * is not on their Drive at all.
 *
 * PLATFORM_ADMIN only, like every other write to `tenants.drive_service_account`.
 */

// A freshly minted key is not accepted by Google immediately, and the probe
// waits it out (NEW_KEY_RETRY_DELAYS_MS, ~35s). The default 10s budget would
// kill the request mid-wait and leave the rotation half-applied with no
// rollback — the one outcome this route is built to make impossible.
export const maxDuration = 60;
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;

  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true },
  });
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  const existing = await getServiceAccountInfo(tenantId);
  if (!existing) {
    return NextResponse.json(
      { error: "This district has no service account of its own to rotate." },
      { status: 400 }
    );
  }
  // Rotating an unproven key would be rotating something that was never known
  // to work: the new key could fail its probe for a reason that had nothing to
  // do with the rotation, and the rollback would restore a key that is equally
  // unusable. Prove the current one first.
  if (!existing.verifiedAt) {
    return NextResponse.json(
      {
        error:
          "This district's current key has not been verified yet. Verify it before rotating — otherwise there is no known-good key to fall back to.",
        serviceAccount: existing,
      },
      { status: 400 }
    );
  }

  let result;
  try {
    result = await rotateTenantServiceAccountKey(tenantId);
  } catch (e) {
    console.error("[/api/admin/tenants/rotate] key rotation failed:", e);
    const status =
      (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status;
    const message = e instanceof Error ? e.message : "";
    // Distinguished because the advice differs completely: one is "your GCP
    // grants are wrong", one is "try that again shortly", and the third is a
    // real problem with this district's Drive.
    const unpublished = /invalid_grant|Invalid JWT Signature/i.test(message);
    return NextResponse.json(
      {
        error:
          status === 403 && !unpublished
            ? "Google refused the request. The platform service account needs Service Account Key Admin on the GCP project to issue and delete keys."
            : unpublished
              ? "Google had not accepted the new key yet, even after waiting. This district is back on its previous key and nothing is broken — try rotating again in a minute."
              : e instanceof Error
                ? e.message
                : "Could not rotate the key.",
        // The district is back on their previous key; say so explicitly rather
        // than leaving an admin to guess whether Drive is now broken.
        serviceAccount: await getServiceAccountInfo(tenantId),
      },
      { status: 502 }
    );
  }

  clearSettingsCache();

  return NextResponse.json({
    serviceAccount: await getServiceAccountInfo(tenantId),
    // A key left behind in GCP costs one of the ten slots on this account and
    // is still a live credential, so it is surfaced rather than logged only.
    oldKeyDeleted: result.oldKeyDeleted,
  });
}
