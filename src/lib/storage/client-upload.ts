"use client";

// District files: ask /api/storage/upload-token for a presigned PUT into the
// district's own Neon bucket, then send the bytes straight there. The server
// picks the object key (see the route for why), so these return the pathname
// it chose — ingest binds the row to it.
//
// Help videos are platform-wide and still live in Vercel Blob, so
// uploadHelpVideo keeps the Blob presigned flow, paired with its own route.
import { uploadPresigned } from "@vercel/blob/client";
import { platformHelpVideoPath } from "./paths";

type HostedUploadTarget =
  | { kind: "attachment"; meetingId: string; sectionId: string; itemId: string }
  | { kind: "minutes"; meetingId: string }
  | { kind: "policies" };

export interface PresignedUpload {
  pathname: string;
  url: string;
  headers: Record<string, string>;
}

async function requestPresignedUpload(
  handleUploadUrl: string,
  file: File,
  target: HostedUploadTarget
): Promise<PresignedUpload> {
  const res = await fetch(handleUploadUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...target,
      fileName: file.name,
      contentType: file.type || "application/octet-stream",
      size: file.size,
    }),
  });
  const json = (await res.json().catch(() => null)) as
    | (Partial<PresignedUpload> & { error?: string })
    | null;
  if (!res.ok || !json?.url || !json.pathname) {
    throw new Error(json?.error || "Could not start the upload");
  }
  return { pathname: json.pathname, url: json.url, headers: json.headers ?? {} };
}

/**
 * PUT the file to a presigned URL. XMLHttpRequest rather than fetch, because
 * fetch has no upload-progress event. The signature covers Content-Type and
 * Content-Length, so both must match what the route signed — the browser sets
 * Content-Length itself from the File.
 */
export function putToPresignedUrl(
  upload: PresignedUpload,
  file: File,
  onProgress?: (pct: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", upload.url);
    for (const [name, value] of Object.entries(upload.headers)) {
      xhr.setRequestHeader(name, value);
    }
    if (onProgress) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onProgress((ev.loaded / ev.total) * 100);
      };
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed — check your connection and try again"));
    xhr.onabort = () => reject(new Error("Upload was cancelled"));
    xhr.send(file);
  });
}

async function uploadHostedFile(
  file: File,
  target: HostedUploadTarget,
  handleUploadUrl: string,
  onProgress?: (pct: number) => void
): Promise<{ pathname: string }> {
  const upload = await requestPresignedUpload(handleUploadUrl, file, target);
  await putToPresignedUrl(upload, file, onProgress);
  return { pathname: upload.pathname };
}

export async function uploadHostedAttachment(opts: {
  file: File;
  meetingId: string;
  sectionId: string;
  itemId: string;
  handleUploadUrl: string;
  onProgress?: (pct: number) => void;
}): Promise<{ pathname: string }> {
  return uploadHostedFile(
    opts.file,
    { kind: "attachment", meetingId: opts.meetingId, sectionId: opts.sectionId, itemId: opts.itemId },
    opts.handleUploadUrl,
    opts.onProgress
  );
}

export async function uploadHostedMinutes(opts: {
  file: File;
  meetingId: string;
  handleUploadUrl: string;
  onProgress?: (pct: number) => void;
}): Promise<{ pathname: string }> {
  return uploadHostedFile(
    opts.file,
    { kind: "minutes", meetingId: opts.meetingId },
    opts.handleUploadUrl,
    opts.onProgress
  );
}

/**
 * A Library policy manual. Unlike the two above it names no parent record —
 * a manual belongs to the district — so the server authorizes it with the
 * Library's own SUPERUSER + Pro + libraryEnabled gates rather than a
 * meeting/item access check.
 */
export async function uploadHostedPolicy(opts: {
  file: File;
  handleUploadUrl: string;
  onProgress?: (pct: number) => void;
}): Promise<{ pathname: string }> {
  return uploadHostedFile(opts.file, { kind: "policies" }, opts.handleUploadUrl, opts.onProgress);
}

/**
 * A help-article video, attached from Platform Settings → Help Content.
 * Platform-wide (no tenantId), so it stays in Vercel Blob: the upload-token
 * route scopes the key to `platform/help/{topicId}/...`.
 */
export async function uploadHelpVideo(opts: {
  file: File;
  topicId: string;
  handleUploadUrl: string;
  onProgress?: (pct: number) => void;
}): Promise<{ pathname: string }> {
  const pathname = platformHelpVideoPath({
    topicId: opts.topicId,
    uploadId: crypto.randomUUID(),
    fileName: opts.file.name,
  });
  const result = await uploadPresigned(pathname, opts.file, {
    access: "private",
    handleUploadUrl: opts.handleUploadUrl,
    multipart: opts.file.size > 4.5 * 1024 * 1024,
    onUploadProgress: opts.onProgress
      ? (ev) => opts.onProgress!(ev.percentage)
      : undefined,
  });
  return { pathname: result.pathname };
}
