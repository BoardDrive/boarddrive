import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { setupCredentialForTenant } from "@/lib/google/drive-credential";
import {
  scanSharedWithCredential,
  getOrCreateSubfolder,
  DriveNotConfiguredError,
} from "@/lib/google/drive";
import { checkDriveAvailability } from "@/lib/db/drive-claims";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { driveConnectDenial } from "@/lib/plan-limits";

/**
 * The folder the app makes inside a Shared Drive an admin shared with us.
 *
 * The old flow asked the admin to create this by hand, empty, because a
 * `drive.file` grant could not be laundered onto a folder that already had
 * children. Nothing needs that now — the service account is a member of the
 * drive, so it can make its own folder and has full control of it.
 */
const AGENDAS_FOLDER_NAME = "Agendas";

/**
 * POST /api/admin/drive/setup/prepare-folder  { id: string }
 *
 * Turns a scan candidate into the folder id the rest of setup saves. A drive
 * gets an "Agendas" folder found-or-created inside it; a folder the admin
 * shared directly is already the destination and passes straight through.
 *
 * The id is RE-SCANNED rather than trusted, and the kind comes from that scan
 * rather than from the request. Both matter: without the re-scan this would
 * create a folder inside any drive id a caller cared to name, and taking
 * `kind` from the client would let a drive be declared a folder to skip the
 * claim check below.
 *
 * It deliberately does not save anything. `PUT /api/settings` remains the only
 * writer of `driveRootFolderId`, because it is where the drive-claim guard
 * lives (resolveSharedDriveId → checkDriveAvailability → claimDrive); a second
 * write path here would be exactly the hole that guard exists to close.
 */
export async function POST(req: NextRequest) {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const planDenial = await driveConnectDenial(await getTenantPlan());
  if (planDenial) return planDenial;

  const tenantId = await getTenantId().catch(() => null);
  if (!tenantId) {
    return NextResponse.json({ error: "No district context" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  const cred = await setupCredentialForTenant(tenantId);
  if (cred.kind !== "tenant") {
    return NextResponse.json(
      {
        error: "This district does not have its own Google service account yet.",
        code: "no-dedicated-account",
      },
      { status: 409 }
    );
  }

  try {
    const match = (await scanSharedWithCredential(cred)).find((c) => c.id === id);
    if (!match) {
      // Either it was never shared, or the share was withdrawn between the
      // scan the admin clicked and this call.
      return NextResponse.json(
        {
          error: "That drive or folder is no longer shared with this district.",
          code: "not-shared",
        },
        { status: 404 }
      );
    }

    if (match.kind === "folder") {
      return NextResponse.json({ folderId: match.id, folderName: match.name });
    }

    const availability = await checkDriveAvailability(match.id, tenantId);
    if (!availability.available) {
      return NextResponse.json(
        {
          error: availability.claimedBy
            ? `That Shared Drive is already connected to ${availability.claimedBy}.`
            : "That Shared Drive is already connected to another district.",
          code: "claimed",
        },
        { status: 409 }
      );
    }

    const folderId = await getOrCreateSubfolder(cred, AGENDAS_FOLDER_NAME, match.id);
    return NextResponse.json({ folderId, folderName: AGENDAS_FOLDER_NAME });
  } catch (e) {
    if (e instanceof DriveNotConfiguredError) {
      return NextResponse.json(
        { error: "Google Drive is not configured on this deployment.", code: "not-configured" },
        { status: 503 }
      );
    }
    console.error("[/api/admin/drive/setup/prepare-folder] failed:", e);
    return NextResponse.json({ error: "Could not prepare the Drive folder" }, { status: 502 });
  }
}
