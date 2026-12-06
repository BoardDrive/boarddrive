/**
 * Per-instance cache in front of `exportOfficeFileAsPdf`.
 *
 * Each conversion costs a Drive copy, an export and a delete (seconds, and a
 * trashed copy in the district's Shared Drive when the delete is refused), and
 * a board member opening the same document twice should not pay that twice.
 * Best-effort like the rest of this app's per-instance caches: small, short,
 * and never the only copy of anything — a miss just converts again.
 *
 * Only ever reached after the file route's own access checks, so the cache
 * holds nothing a caller could not have fetched; the key carries the tenant as
 * well as the Drive id so one district's entry can never answer another's.
 */
import type { DriveCredential } from "./drive-credential";
import { exportOfficeFileAsPdf } from "./drive";

const TTL_MS = 10 * 60_000;
const MAX_ENTRIES = 20;
/** Bigger renditions are served but not kept, so the cache stays bounded. */
const MAX_CACHED_BYTES = 8 * 1024 * 1024;

const cache = new Map<string, { pdf: Buffer; at: number }>();
const inFlight = new Map<string, Promise<Buffer>>();

export async function officePdfFor(
  cred: DriveCredential,
  tenantId: string,
  driveFileId: string,
  mimeType: string
): Promise<Buffer> {
  const key = `${tenantId}:${driveFileId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    // Re-insert so eviction below drops the least recently used entry.
    cache.delete(key);
    cache.set(key, hit);
    return hit.pdf;
  }
  cache.delete(key);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const work = exportOfficeFileAsPdf(cred, driveFileId, mimeType)
    .then((pdf) => {
      if (pdf.length <= MAX_CACHED_BYTES) {
        cache.set(key, { pdf, at: Date.now() });
        while (cache.size > MAX_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      }
      return pdf;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/** Test hook. */
export function clearOfficePdfCache(): void {
  cache.clear();
  inFlight.clear();
}
