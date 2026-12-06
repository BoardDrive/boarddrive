import { createHash } from "node:crypto";
import { INLINE_INGEST_MAX_BYTES } from "@/lib/constants";

/**
 * The inline bytes, if they are exactly the Drive file: within the inline size
 * cap, the same size Drive reports, and the same MD5. Returns null otherwise,
 * logging a mismatch — which the client never produces on its own, so it is
 * worth seeing.
 */
export async function matchingInlineBytes(
  inlineFile: File | null,
  driveMd5: string | null | undefined,
  driveSize: number
): Promise<Buffer | null> {
  if (!inlineFile || inlineFile.size > INLINE_INGEST_MAX_BYTES || !driveMd5) return null;
  if (inlineFile.size !== driveSize) {
    console.warn("[/api/drive/ingest] inline bytes differ in size from the Drive file; downloading instead");
    return null;
  }
  const bytes = Buffer.from(await inlineFile.arrayBuffer());
  if (createHash("md5").update(bytes).digest("hex") !== driveMd5) {
    console.warn("[/api/drive/ingest] inline bytes do not match the Drive file's MD5; downloading instead");
    return null;
  }
  return bytes;
}
