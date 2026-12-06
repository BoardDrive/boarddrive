import type { DriveCredential } from "./drive-credential";
import { downloadFileStream, getFileMetadata } from "./drive";
import { isDriveNotFoundError } from "./drive-missing-file";
import { serveByteRange } from "@/lib/http/serve-byte-range";
import type { NextRequest } from "next/server";

export interface ServeDriveFileOptions {
  request: NextRequest;
  cred: DriveCredential;
  driveFileId: string;
  /**
   * The size recorded in the tenant DB, used only as a fallback when Drive
   * can't be asked. It is NOT authoritative — `attachments.fileSize` is written
   * from the upload request body and never reconciled with Drive — so a range
   * response must never be sized from it. See `resolveTotalSize`.
   */
  fileSize: number;
  contentType: string;
  disposition: string;
  cacheControl: string;
  extraHeaders?: Record<string, string>;
}

/**
 * Drive file sizes, cached briefly.
 *
 * pdf.js answers one document view with dozens of `Range` requests, and each
 * one needs the true total before it can emit `Content-Range`. Without this
 * that would be dozens of metadata round trips per view; with it, one.
 *
 * A short TTL is the whole safety story: the value is only ever used to size a
 * response we are about to stream, so the worst case for a stale entry is the
 * same 416/short-read a concurrent overwrite would cause anyway.
 */
const SIZE_TTL_MS = 60_000;
const SIZE_CACHE_MAX = 500;
const sizeCache = new Map<string, { size: number; expiresAt: number }>();

async function resolveTotalSize(
  cred: DriveCredential,
  driveFileId: string,
  fallback: number
): Promise<number> {
  const now = Date.now();
  const hit = sizeCache.get(driveFileId);
  if (hit && hit.expiresAt > now) return hit.size;

  try {
    const meta = await getFileMetadata(cred, driveFileId);
    const size = Number(meta.size ?? 0);
    if (Number.isFinite(size) && size > 0) {
      // Cheapest possible bound: drop the oldest insertion when full. Insertion
      // order is Map's iteration order, so this is one delete, no bookkeeping.
      if (sizeCache.size >= SIZE_CACHE_MAX) {
        const oldest = sizeCache.keys().next().value;
        if (oldest !== undefined) sizeCache.delete(oldest);
      }
      sizeCache.set(driveFileId, { size, expiresAt: now + SIZE_TTL_MS });
      return size;
    }
  } catch (err) {
    // The file is not there to size or stream. Hand that to the caller, which
    // decides whether it is a missing file or a broken connection; falling back
    // to the recorded size would only fail again on the download.
    if (isDriveNotFoundError(err)) throw err;
    console.error(`[serve-drive-file] metadata lookup failed for ${driveFileId}:`, err);
  }

  return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

/**
 * Stream a Drive file through our origin with HTTP byte-range support.
 * Falls back to a full stream when the total size can't be established.
 */
export async function serveDriveFileWithRange(opts: ServeDriveFileOptions) {
  const {
    request,
    cred,
    driveFileId,
    fileSize,
    contentType,
    disposition,
    cacheControl,
    extraHeaders,
  } = opts;

  const baseHeaders: Record<string, string> = {
    "Content-Disposition": disposition,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    // The body differs by request header, so any shared cache in front of us
    // has to key on it. Without this a CDN may serve a cached 206 to a client
    // that asked for the whole file.
    Vary: "Range",
    ...extraHeaders,
  };

  const rangeHeader = request.headers.get("range");

  // No Range: stream the whole file and let Drive's own content-length speak.
  // This is the common path (downloads, first paint) and it costs no metadata
  // call at all.
  if (!rangeHeader && request.method !== "HEAD") {
    const { stream, contentLength } = await downloadFileStream(cred, driveFileId);
    const headers: Record<string, string> = { ...baseHeaders, "Content-Type": contentType };
    if (contentLength) headers["Content-Length"] = contentLength;
    return new Response(stream, { status: 200, headers });
  }

  // A partial response has to declare the true total — a wrong one silently
  // truncates the file the browser reassembles — so ask Drive, not the DB.
  const totalSize = await resolveTotalSize(cred, driveFileId, fileSize);

  if (totalSize <= 0) {
    // Size unknown: we can't honour a range, so answer the whole file and let
    // the client fall back to a non-range read (pdf.js does this on a 200).
    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { ...baseHeaders, "Content-Type": contentType },
      });
    }
    const { stream, contentLength } = await downloadFileStream(cred, driveFileId);
    const headers: Record<string, string> = { ...baseHeaders, "Content-Type": contentType };
    if (contentLength) headers["Content-Length"] = contentLength;
    return new Response(stream, { status: 200, headers });
  }

  return serveByteRange({
    method: request.method,
    rangeHeader,
    totalSize,
    contentType,
    headers: baseHeaders,
    openRange: async (range) => {
      const { stream, contentLength } = await downloadFileStream(cred, driveFileId, range);
      return { stream, contentLength };
    },
  });
}
