/**
 * Read an uploaded document out of a request, whichever way it arrived.
 *
 * The minutes upload accepts two shapes and always has: a `multipart/form-data`
 * body with the bytes in it, or a JSON body naming a file the user picked from
 * their own Drive, which the server then downloads on their behalf. Both the
 * upload route and the date-check route in front of it need the same bytes, and
 * they were about to hold two copies of the Workspace export table and two
 * size-limit checks. One drifting from the other means a file the check reads
 * and the upload rejects, or worse.
 *
 * Returns `{ response }` on failure, matching the auth helpers — callers use
 * `if ("response" in source) return source.response;` rather than a try/catch.
 */
import { NextRequest, NextResponse } from "next/server";
import { getValidAccessToken } from "@/lib/google/token";
import { refuseDriveGrantWhileImpersonating } from "@/lib/google/impersonation-guard";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";

/** Google Workspace types that must be exported to a real format before use. */
const EXPORT_MAP: Record<string, { mimeType: string; ext: string }> = {
  "application/vnd.google-apps.document": { mimeType: "application/pdf", ext: ".pdf" },
  "application/vnd.google-apps.spreadsheet": {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: ".xlsx",
  },
  "application/vnd.google-apps.presentation": { mimeType: "application/pdf", ext: ".pdf" },
};

export interface UploadSource {
  buffer: Buffer;
  mimeType: string;
  /** Lowercased extension including the dot, or "" when the source has none. */
  ext: string;
  /** The uploader's own file name, when there was one. */
  fileName: string | null;
}

function tooLarge(): NextResponse {
  return NextResponse.json(
    { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
    { status: 413 }
  );
}

export async function readUploadSource(
  request: NextRequest,
  userId: string
): Promise<UploadSource | { response: NextResponse }> {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return { response: NextResponse.json({ error: "No file provided" }, { status: 400 }) };
    }
    if (file.size > MAX_UPLOAD_BYTES) return { response: tooLarge() };
    const parts = file.name.split(".");
    return {
      buffer: Buffer.from(await file.arrayBuffer()),
      mimeType: file.type || "application/octet-stream",
      ext: parts.length > 1 ? `.${parts.pop()!.toLowerCase()}` : "",
      fileName: file.name || null,
    };
  }

  const body = (await request.json()) as DrivePickerBody;
  return readDrivePickerSource(body, userId);
}

export type DrivePickerBody = {
  sourceFileId?: string;
  mimeType?: string;
  fileName?: string;
};

/** Drive-picker JSON body, already parsed (so POST can branch on `storageKey` first). */
export async function readDrivePickerSource(
  body: DrivePickerBody,
  userId: string
): Promise<UploadSource | { response: NextResponse }> {
  if (!body.sourceFileId) {
    return { response: NextResponse.json({ error: "Missing sourceFileId" }, { status: 400 }) };
  }

  // A Drive pick is read with the signed-in person's own token; while
  // impersonating, `userId` is the target's.
  const refused = await refuseDriveGrantWhileImpersonating();
  if (refused) return { response: refused };

  const accessToken = await getValidAccessToken(userId);
  const sourceMimeType = body.mimeType ?? "";
  const exportInfo = EXPORT_MAP[sourceMimeType];
  const isWorkspace = !!exportInfo;

  const downloadUrl = isWorkspace
    ? `https://www.googleapis.com/drive/v3/files/${body.sourceFileId}/export?mimeType=${encodeURIComponent(exportInfo.mimeType)}`
    : `https://www.googleapis.com/drive/v3/files/${body.sourceFileId}?alt=media`;

  const downloadRes = await fetch(downloadUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!downloadRes.ok) {
    return {
      response: NextResponse.json(
        { error: "Failed to download file from Google Drive" },
        { status: 502 }
      ),
    };
  }

  // Reject oversize files before buffering. Workspace exports don't have a
  // canonical file size until the response arrives, so we check Content-Length
  // here and re-check the buffer length below as a backstop.
  const advertisedSize = Number(downloadRes.headers.get("content-length") ?? "");
  if (Number.isFinite(advertisedSize) && advertisedSize > MAX_UPLOAD_BYTES) {
    return { response: tooLarge() };
  }

  const buffer = Buffer.from(await downloadRes.arrayBuffer());
  if (buffer.length > MAX_UPLOAD_BYTES) return { response: tooLarge() };

  return {
    buffer,
    mimeType: isWorkspace ? exportInfo.mimeType : sourceMimeType,
    ext: isWorkspace ? exportInfo.ext : "",
    fileName: body.fileName ?? null,
  };
}
