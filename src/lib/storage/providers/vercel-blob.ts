import { BlobNotFoundError, del, get, head } from "@vercel/blob";
import type { ByteRange } from "@/lib/http/byte-range";

/**
 * The platform-wide Vercel Blob store — now used ONLY for help-article videos
 * (`platform/help/{topicId}/…`), which belong to no district.
 *
 * District files do not come here. Each district's attachments, minutes and
 * policy manuals live in a bucket in its own Neon project; see
 * ../tenant-store.ts and ./neon-s3.ts. Nothing tenant-scoped should import
 * this module.
 */

const ACCESS = "private" as const;

function blobToken(): string | undefined {
  return process.env.BLOB_READ_WRITE_TOKEN;
}

/**
 * True when this deployment can accept help-video uploads.
 *
 * The help-video upload route uses the SDK's presigned flow, which needs two
 * things:
 *
 *  - BLOB_WEBHOOK_PUBLIC_KEY — `handleUploadPresigned` resolves it and throws
 *    "Missing webhook public key" up front, even though this app sets no
 *    onUploadCompleted (ingest is client-driven, so no callback is used).
 *  - Store credentials for `issueSignedToken`, which goes through the SDK's
 *    normal auth: OIDC + BLOB_STORE_ID on Vercel, or a read-write token.
 *
 * Both come from linking a private Blob store, so a correctly linked
 * deployment needs no long-lived secret. Gating on them means a deployment
 * missing either one shows "File storage is not available on this server"
 * instead of a working-looking button that fails at mint time.
 */
export function hostedStorageConfigured(): boolean {
  return !!process.env.BLOB_WEBHOOK_PUBLIC_KEY && hostedStorageReachable();
}

/**
 * True when this process can reach the store for server-side work — reading,
 * listing, deleting — via the SDK's `resolveBlobAuth` (OIDC + BLOB_STORE_ID,
 * or a read-write token).
 *
 * Deliberately looser than hostedStorageConfigured, which additionally needs
 * the webhook key the upload route requires: serving and deleting existing
 * help videos must keep working on a deployment that cannot mint uploads.
 */
export function hostedStorageReachable(): boolean {
  return !!(blobToken() || process.env.BLOB_STORE_ID);
}

export async function blobHead(pathname: string) {
  return head(pathname, { token: blobToken() });
}

/** True when a Blob error means the object is already gone (safe to clear DB columns). */
export function hostedObjectAlreadyGone(err: unknown): boolean {
  if (err instanceof BlobNotFoundError) return true;
  if (err && typeof err === "object" && "name" in err && (err as { name: string }).name === "BlobNotFoundError") {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /not found/i.test(message) && /\b404\b/.test(message);
}

export async function blobDelete(pathname: string): Promise<void> {
  try {
    await del(pathname, { token: blobToken() });
  } catch (err) {
    if (hostedObjectAlreadyGone(err)) return;
    throw err;
  }
}

export async function blobGetStream(
  pathname: string,
  range?: ByteRange
): Promise<{ stream: ReadableStream; size: number | null; contentType: string | null }> {
  const headers: Record<string, string> = {};
  if (range) {
    headers.Range = `bytes=${range.start}-${range.end}`;
  }
  const result = await get(pathname, {
    access: ACCESS,
    headers,
    token: blobToken(),
  });
  // The SDK types only 200/304. A Range request may still return a body
  // stream (200 with a sliced object, or an untyped 206). Any non-null stream
  // is usable; 304 / missing blob is a miss.
  if (!result?.stream) {
    throw new Error("Hosted file not found");
  }
  if (range) {
    // The caller (serveByteRange) has already emitted Content-Length for the
    // slice and will stream this body verbatim, so a store that ignores the
    // Range header must be a loud error here — otherwise pdf.js receives the
    // file's FIRST N bytes labeled as bytes start–end: silent corruption, not
    // a failure. result.statusCode is hardcoded to 200 by the SDK, so the
    // response headers are the only trustworthy signal: a real 206 carries
    // Content-Range, and result.blob.size is the response's Content-Length,
    // which equals the slice length whenever the range was honored (including
    // the full-object case, where the slice IS the object).
    const expected = range.end - range.start + 1;
    const contentRange = result.headers?.get?.("content-range") ?? null;
    const honored =
      (contentRange !== null && contentRange.startsWith(`bytes ${range.start}-`)) ||
      result.blob.size === expected;
    if (!honored) {
      throw new Error(
        `Hosted storage did not honor the byte range (${headers.Range}); refusing to serve a mismatched body`
      );
    }
  }
  return {
    stream: result.stream,
    size: result.blob.size,
    contentType: result.blob.contentType,
  };
}
