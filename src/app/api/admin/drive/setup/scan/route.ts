import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { setupCredentialForTenant } from "@/lib/google/drive-credential";
import {
  scanSharedWithCredential,
  DriveNotConfiguredError,
  type DriveScanCandidate,
} from "@/lib/google/drive";
import { checkDriveAvailability } from "@/lib/db/drive-claims";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { driveConnectDenial } from "@/lib/plan-limits";

/**
 * GET /api/admin/drive/setup/scan
 *
 * "What has this district shared with us so far?" — the read the Connect
 * Google Drive modal polls while the admin is in Drive adding our address to
 * their Shared Drive.
 *
 * This replaces the Picker's job of naming a folder, and it is a better answer
 * to the same question: the Picker can only report a folder the admin opened
 * in it, under `drive.file`, which is why the old flow then had to launder that
 * per-file grant into a service-account permission and demanded a new, empty
 * folder to do it. A drive membership needs no laundering — the account we
 * actually write with can see the folder directly.
 *
 * THE GATE THAT MATTERS: a district with no service account of its own falls
 * back to the shared platform account (`setupCredentialForTenant`), and that
 * account is a member of every district's Shared Drive. Scanning on it would
 * answer this district's setup screen with every OTHER district's drives —
 * names included. So the scan is refused there rather than filtered, and the
 * client falls back to the Picker, which has no such property because it
 * reports only what this admin personally opened. `scanSharedWithCredential`
 * throws on the platform credential too; this is the check that produces a
 * useful answer instead of a 500.
 */
export async function GET() {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  // Same gate as minting and sharing: a district that cannot connect a Drive
  // has no business enumerating one.
  const planDenial = await driveConnectDenial(await getTenantPlan());
  if (planDenial) return planDenial;

  const tenantId = await getTenantId().catch(() => null);
  if (!tenantId) {
    return NextResponse.json({ error: "No district context" }, { status: 400 });
  }

  const cred = await setupCredentialForTenant(tenantId);
  if (cred.kind !== "tenant") {
    // Not an error the admin can act on, and not a failure of their setup —
    // it means this district is still on the shared account. `code` is what
    // the client keys the Picker fallback off.
    return NextResponse.json(
      {
        error: "This district does not have its own Google service account yet.",
        code: "no-dedicated-account",
      },
      { status: 409 }
    );
  }

  let found: DriveScanCandidate[];
  try {
    found = await scanSharedWithCredential(cred);
  } catch (e) {
    if (e instanceof DriveNotConfiguredError) {
      return NextResponse.json(
        { error: "Google Drive is not configured on this deployment.", code: "not-configured" },
        { status: 503 }
      );
    }
    console.error("[/api/admin/drive/setup/scan] scan failed:", e);
    return NextResponse.json({ error: "Could not read Google Drive" }, { status: 502 });
  }

  // A drive another district already claimed is reported, not hidden. Dropping
  // it silently would leave an admin staring at a share they can see succeeded
  // in Drive with nothing to show for it here; saying it is spoken for is at
  // least a fact they can take to whoever owns it. `claimedBy` is deliberately
  // not echoed — see checkDriveAvailability, the name is for the district that
  // owns the drive, not for whoever just tried to take it.
  const candidates = await Promise.all(
    found.map(async (c) => {
      // Only a Shared Drive carries a claim. A directly-shared folder is
      // resolved to its enclosing drive at save time by PUT /api/settings,
      // which is where that check belongs and already lives.
      if (c.kind !== "drive") return { ...c, available: true };
      const { available } = await checkDriveAvailability(c.id, tenantId);
      return { ...c, available };
    })
  );

  return NextResponse.json({ candidates });
}
