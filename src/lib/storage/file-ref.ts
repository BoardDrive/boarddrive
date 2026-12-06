import { HTML_PASTE_MIME } from "@/lib/types";
import { isStorageProvider, type FileRef, type FileRow } from "./types";

/**
 * Discriminate where an attachment/minutes row's bytes live.
 *
 * Drive wins if both backends are set (migrate crash window: Drive copy
 * committed, hosted object not yet deleted). Link/HTML only apply when there
 * are no stored bytes.
 */
export function fileRef(row: FileRow): FileRef {
  if (row.driveFileId) {
    return { kind: "drive", driveFileId: row.driveFileId };
  }
  if (row.storageKey && isStorageProvider(row.storageProvider)) {
    return { kind: "hosted", provider: row.storageProvider, key: row.storageKey };
  }
  const mime = row.mimeType ?? "";
  if (row.htmlContent || mime === HTML_PASTE_MIME) {
    return { kind: "html" };
  }
  if (row.url) {
    return { kind: "link", url: row.url };
  }
  return null;
}

export function hasStoredBytes(row: FileRow): boolean {
  const ref = fileRef(row);
  return ref?.kind === "drive" || ref?.kind === "hosted";
}

export function isPdfMergeable(row: FileRow & { mimeType: string }): boolean {
  return row.mimeType.includes("pdf") && hasStoredBytes(row);
}

export function isExternalLink(row: FileRow): boolean {
  return fileRef(row)?.kind === "link";
}
