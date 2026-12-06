import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getPlatformSetting, getTenantSettingFresh } from "@/lib/settings";
import { getTenantId } from "@/lib/tenant";
import { getFileMetadata } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";

// GET /api/admin/drive/root-folder
// Display metadata for the root folder this district already has configured, so
// the settings UI can say "Board Meetings" instead of a 33-character id.
//
// Deliberately takes no id parameter. For any district still on the shared
// platform account — a member of every district's Shared Drive — a lookup that
// resolved an arbitrary id would let one district's superuser read folder names
// out of another's, the same boundary `driveClaims` exists to hold. A district
// on its own credential can't reach a foreign folder anyway, but the parameter
// would still be there for the ones that can. Answering only for the id already
// stored in the caller's own tenant settings keeps that shut for both.
export async function GET() {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const tenantId = await getTenantId().catch(() => null);
  const folderId = tenantId
    // Fresh: this is what names the folder on the settings card, and it is
    // fetched the moment a connect run finishes saving one. A cached miss from
    // the page load before it would show the raw id instead of the name and
    // read as a failure. See getTenantSettingFresh.
    ? await getTenantSettingFresh("driveRootFolderId", tenantId)
    : await getPlatformSetting("driveRootFolderId");

  if (!folderId) return NextResponse.json({ folder: null });

  try {
    // This district's own credential once it has a verified one — the label
    // has to come from the same account that will actually read the folder,
    // or a district whose drive the platform account has already been removed
    // from would show a nameless root while everything else works fine.
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    const metadata = await getFileMetadata(cred, folderId);
    return NextResponse.json({
      folder: {
        id: folderId,
        name: metadata.name ?? null,
        // Items in a Shared Drive carry driveId; My Drive items don't. Surfaced
        // so the UI can warn before the admin discovers it at upload time.
        inSharedDrive: !!(metadata as { driveId?: string }).driveId,
      },
    });
  } catch (e) {
    // Non-fatal — this is a label, not a gate. The UI falls back to the raw id,
    // and "Test connection" is still the place that explains a broken folder.
    console.error("[/api/admin/drive/root-folder] lookup failed:", e);
    return NextResponse.json({
      folder: { id: folderId, name: null, inSharedDrive: null },
    });
  }
}
