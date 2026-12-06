/**
 * POST /api/drive/upload-session
 *
 * Creates a Google Drive resumable upload session so the browser can upload
 * an attachment directly to Drive, bypassing the serverless request-body cap
 * (Vercel rejects bodies over ~4.5 MB at the edge — the reason multipart
 * uploads through /api/drive/upload failed for larger files).
 *
 * Flow:
 *   1. Client POSTs { fileName, mimeType, fileSize, meetingId, sectionId,
 *      itemId }; we validate the full attachment target before minting a
 *      session under the meeting's draft folder.
 *   2. Client PUTs the file bytes to `sessionUri` directly to Google.
 *   3. Google's 2xx response contains the new file's `id` — the client passes
 *      it to /api/drive/ingest to run processing and create the attachment.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import {
  createResumableUploadSession,
  resolveMeetingDraftFolder,
  warmDriveClient,
} from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { validateAttachmentTarget } from "@/lib/attachments/validate-target";
import { driveWritesEnabled } from "@/lib/storage/writes-to";

/**
 * GET /api/drive/upload-session — warm-up, sent alongside the one on
 * /api/drive/ingest when the uploader opens the file picker. This route runs
 * first in a Drive upload and is its own function, so it has its own cold
 * start and its own Google token to mint. Mints that token; creates nothing.
 */
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  const tenantId = await getTenantId();
  if (tenantId && (await driveWritesEnabled(tenantId))) {
    try {
      await warmDriveClient(await credentialForTenant(tenantId));
    } catch (err) {
      console.warn("[/api/drive/upload-session] warm-up failed (ignored):", err);
    }
  }
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // Drive upload is available on DEFAULT as well as PRO. This route only hands
  // back a resumable Drive URL — the plan decides which pipeline processes the
  // bytes afterwards, in /api/drive/ingest. The capability gate below is the
  // district's own off switch, not a plan check — driveUploadsEnabled is
  // pro:false in the registry.
  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as {
    fileName?: string;
    mimeType?: string;
    fileSize?: number;
    meetingId?: string;
    sectionId?: string;
    itemId?: string;
  } | null;

  const fileName = typeof body?.fileName === "string" ? body.fileName.trim() : "";
  // Drag-dropped files of unknown type report "" — store as generic binary.
  const mimeType =
    typeof body?.mimeType === "string" && body.mimeType.trim().length > 0
      ? body.mimeType.trim()
      : "application/octet-stream";
  const fileSize = body?.fileSize;
  const meetingId = body?.meetingId;
  const sectionId = body?.sectionId;
  const itemId = body?.itemId;

  if (!fileName || !meetingId || !sectionId || !itemId) {
    return NextResponse.json(
      { error: "Missing required fields: fileName, fileSize, meetingId, sectionId, itemId" },
      { status: 400 }
    );
  }
  if (typeof fileSize !== "number" || !Number.isInteger(fileSize) || fileSize <= 0) {
    return NextResponse.json(
      { error: "fileSize must be a positive integer" },
      { status: 400 }
    );
  }
  if (fileSize > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
      { status: 413 }
    );
  }

  // Full target validation BEFORE minting a session URI — the URI writes
  // into the tenant's draft folder, so it must never be handed to a caller
  // who can't attach to this item.
  const target = await validateAttachmentTarget(result.user, meetingId, sectionId, itemId);
  if ("response" in target) return target.response;

  try {
    // The browser PUTs bytes straight to Google against this session, so the
    // credential that mints it is the one that ends up owning the file — must
    // match what /api/drive/ingest resolves when it finalizes the same file.
    // Both resolve from the same request-scoped tenant, so they always agree.
    const tenantId = await getTenantId();
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    const parentFolderId = await resolveMeetingDraftFolder(cred, target.meeting);

    // Forward the browser's origin so Google binds the resumable session to it
    // and returns CORS headers on the client's direct PUT. Declaring the size
    // lets Google reject a PUT larger than what was validated above.
    const origin = request.headers.get("origin") || request.nextUrl.origin;
    const { sessionUri } = await createResumableUploadSession(cred,
      fileName,
      mimeType,
      parentFolderId,
      origin,
      fileSize
    );
    return NextResponse.json({ sessionUri });
  } catch (err) {
    console.error("[/api/drive/upload-session] failed:", err);
    return NextResponse.json(
      { error: "Failed to create upload session. Please try again." },
      { status: 500 }
    );
  }
}
