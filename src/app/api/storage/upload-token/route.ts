/**
 * POST /api/storage/upload-token
 *
 * Server half of the direct-to-hosted-storage upload: authorizes one upload to
 * this district's own Neon bucket and answers with a presigned PUT URL the
 * browser sends the bytes to. The bytes never pass through a function, which is
 * what lets a 100 MB scan through Vercel's 4.5 MB request-body cap.
 *
 * The object key is chosen HERE, never by the caller. Each key carries a fresh
 * uuid, so a signed URL can only ever create a new object — it cannot replace
 * an existing attachment, which on a published agenda is part of public
 * notice. (Blob enforced that with `allowOverwrite: false`; a plain S3 PUT
 * overwrites silently, so the guarantee now comes from never signing a key
 * that already exists.) Ingest later re-parses the key to bind the row, and
 * re-checks size and type from the stored object.
 *
 * The URL is narrow: PUT only, one key, the declared Content-Type and exact
 * Content-Length both signed (so the size cap holds), and short-lived.
 *
 * Request body:
 *   { kind: "attachment", meetingId, sectionId, itemId, fileName, contentType, size }
 *   { kind: "minutes", meetingId, fileName, contentType, size }
 *   { kind: "policies", fileName, contentType, size }
 * Response: { pathname, url, headers } — PUT the file to `url` with `headers`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { validateAttachmentTarget } from "@/lib/attachments/validate-target";
import { requireMeetingAccess } from "@/lib/api-helpers";
import {
  incomingAttachmentPath,
  incomingMinutesPath,
  incomingPolicyPath,
} from "@/lib/storage/paths";
import { requirePolicyAdmin } from "@/lib/policies/guard";
import { tenantHostedStorageAvailable, tenantStore } from "@/lib/storage/tenant-store";
import {
  hostedStorageUnavailableResponse,
  missingTenantResponse,
} from "@/lib/storage/tenant";

const TAG = "[/api/storage/upload-token]";

/** URL lifetime. Long enough for a 100 MB upload on a slow link. */
const UPLOAD_WINDOW_SECONDS = 60 * 60;

const UPLOAD_KINDS = ["attachment", "minutes", "policies"] as const;
type UploadKind = (typeof UPLOAD_KINDS)[number];

function isUploadKind(value: unknown): value is UploadKind {
  return typeof value === "string" && (UPLOAD_KINDS as readonly string[]).includes(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * GET /api/storage/upload-token — warm-up, sent when the uploader opens the
 * file picker (see warmUploadRoutes in file-upload.tsx). This route runs first
 * in a hosted upload and is its own function, so its cold start sat between
 * picking a file and the first byte leaving the browser. Resolves the session,
 * the district's storage settings and its S3 client; signs nothing.
 */
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  const tenantId = await getTenantId();
  try {
    if (tenantId && (await tenantHostedStorageAvailable(tenantId))) {
      await tenantStore(tenantId);
    }
  } catch (err) {
    console.warn(`${TAG} warm-up failed (ignored):`, err);
  }
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  if (!(await tenantHostedStorageAvailable(tenantId))) return hostedStorageUnavailableResponse();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || !isUploadKind(body.kind)) {
    return NextResponse.json({ error: "Invalid upload request" }, { status: 400 });
  }
  const { kind, fileName, size } = body;
  if (!nonEmptyString(fileName)) {
    return NextResponse.json({ error: "fileName is required" }, { status: 400 });
  }
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
    return NextResponse.json({ error: "size must be a positive whole number of bytes" }, { status: 400 });
  }
  if (size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
      { status: 413 }
    );
  }
  const contentType =
    nonEmptyString(body.contentType) && body.contentType.length <= 255
      ? body.contentType
      : "application/octet-stream";

  // Which gate applies depends on what is being uploaded. `driveUploadsEnabled`
  // is the switch for agenda/minutes uploads and says nothing about the Library,
  // which has its own plan + feature gates inside requirePolicyAdmin().
  let pathname: string;
  const uploadId = crypto.randomUUID();
  if (kind === "policies") {
    const policy = await requirePolicyAdmin();
    if ("response" in policy) return policy.response;
    pathname = incomingPolicyPath({ tenantId, uploadId, fileName });
  } else {
    const gate = await requireFeature("driveUploadsEnabled");
    if (gate) return gate;

    if (!nonEmptyString(body.meetingId)) {
      return NextResponse.json({ error: "meetingId is required" }, { status: 400 });
    }
    const meetingId = body.meetingId;

    if (kind === "minutes") {
      const access = await requireMeetingAccess(meetingId, "SUPERUSER");
      if ("response" in access) return access.response;
      pathname = incomingMinutesPath({ tenantId, meetingId, uploadId, fileName });
    } else {
      if (!nonEmptyString(body.sectionId) || !nonEmptyString(body.itemId)) {
        return NextResponse.json({ error: "sectionId and itemId are required" }, { status: 400 });
      }
      const target = await validateAttachmentTarget(result.user, meetingId, body.sectionId, body.itemId);
      if ("response" in target) return target.response;
      pathname = incomingAttachmentPath({
        tenantId,
        meetingId,
        sectionId: body.sectionId,
        itemId: body.itemId,
        uploadId,
        fileName,
      });
    }
  }

  try {
    const url = await (await tenantStore(tenantId)).presignPut(pathname, {
      contentType,
      contentLength: size,
      expiresInSeconds: UPLOAD_WINDOW_SECONDS,
    });
    return NextResponse.json({ pathname, url, headers: { "Content-Type": contentType } });
  } catch (err) {
    console.error(`${TAG} failed:`, err);
    return NextResponse.json({ error: "Could not prepare the upload" }, { status: 500 });
  }
}
