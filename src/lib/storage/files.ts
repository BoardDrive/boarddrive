import type { NextRequest } from "next/server";
import {
  copyFile,
  deleteFile,
  downloadFile,
} from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { serveDriveFileWithRange } from "@/lib/google/serve-drive-file";
import { serveByteRange } from "@/lib/http/serve-byte-range";
import { fileRef } from "./file-ref";
import { assertKeyForTenant, tenantPrefix } from "./paths";
import { MissingTenantError } from "./tenant";
import { storeForRef, tenantStore } from "./tenant-store";
import type { FileRef, FileRow, StoredFileRef, StorageProvider } from "./types";
import { DEFAULT_STORAGE_PROVIDER } from "./types";

export type FilePlacement =
  | { kind: "upload"; parentFolderId: string }
  | {
      kind: "existing";
      driveFileId: string;
      /**
       * The file's link, when the caller already fetched its metadata. Saves
       * the ingest pipeline a second Drive round trip for the same field.
       */
      webViewLink?: string;
    }
  | { kind: "hosted"; provider: StorageProvider; key: string };

export function storedRefFromRow(row: FileRow, tenantId: string): StoredFileRef | null {
  if (!tenantId) throw new MissingTenantError();
  const ref = fileRef(row);
  if (ref?.kind === "hosted") {
    assertKeyForTenant(ref.key, tenantId);
    return ref;
  }
  if (ref?.kind === "drive") return ref;
  return null;
}

export function placementFromRef(ref: FileRef): FilePlacement | null {
  if (ref?.kind === "drive") return { kind: "existing", driveFileId: ref.driveFileId };
  if (ref?.kind === "hosted") {
    return { kind: "hosted", provider: ref.provider, key: ref.key };
  }
  return null;
}

export async function getFileBuffer(ref: StoredFileRef, tenantId: string): Promise<Buffer> {
  if (!tenantId) throw new MissingTenantError();
  if (ref.kind === "drive") {
    const cred = await credentialForTenant(tenantId);
    return downloadFile(cred, ref.driveFileId);
  }
  assertKeyForTenant(ref.key, tenantId);
  return (await storeForRef(ref, tenantId)).getBuffer(ref.key);
}

export async function deleteStoredFile(ref: StoredFileRef, tenantId: string): Promise<void> {
  if (!tenantId) throw new MissingTenantError();
  if (ref.kind === "drive") {
    const cred = await credentialForTenant(tenantId);
    await deleteFile(cred, ref.driveFileId);
    return;
  }
  assertKeyForTenant(ref.key, tenantId);
  await (await storeForRef(ref, tenantId)).delete(ref.key);
}

export async function copyStoredFile(
  ref: StoredFileRef,
  tenantId: string,
  dest: { fileName: string; parentFolderId?: string; hostedKey?: string }
): Promise<FilePlacement> {
  if (!tenantId) throw new MissingTenantError();
  if (ref.kind === "drive") {
    if (!dest.parentFolderId) {
      throw new Error("Drive copy requires a destination folder");
    }
    const cred = await credentialForTenant(tenantId);
    const copied = await copyFile(cred, ref.driveFileId, dest.fileName, dest.parentFolderId);
    return { kind: "existing", driveFileId: copied.id };
  }
  const destKey =
    dest.hostedKey ??
    `${tenantPrefix(tenantId)}incoming/copy/${crypto.randomUUID()}/${dest.fileName}`;
  assertKeyForTenant(ref.key, tenantId);
  assertKeyForTenant(destKey, tenantId);
  const copied = await (await storeForRef(ref, tenantId)).copy(ref.key, destKey);
  return { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: copied.key };
}

export async function putHostedFile(opts: {
  tenantId: string;
  key: string;
  buffer: Buffer;
  contentType: string;
}): Promise<{ key: string; size: number }> {
  if (!opts.tenantId) throw new MissingTenantError();
  assertKeyForTenant(opts.key, opts.tenantId);
  return (await tenantStore(opts.tenantId)).put(opts.key, opts.buffer, opts.contentType);
}

export async function headHostedFile(tenantId: string, key: string) {
  if (!tenantId) throw new MissingTenantError();
  assertKeyForTenant(key, tenantId);
  return (await tenantStore(tenantId)).head(key);
}

export async function serveStoredFile(opts: {
  request: NextRequest;
  ref: StoredFileRef;
  tenantId: string;
  fileSize: number;
  contentType: string;
  disposition: string;
  cacheControl: string;
  extraHeaders?: Record<string, string>;
  /**
   * Skip the per-request `head` and size the response from `fileSize`.
   *
   * Only sound when the bytes behind the key cannot change — an object written
   * once under a key that is never reused. A wrong total silently truncates the
   * file the client reassembles, so the default is off and every caller opting
   * in owns that guarantee.
   *
   * Worth it for anything a PDF viewer opens: pdf.js issues dozens of Range
   * requests per view, and without this each one costs a metadata round trip.
   */
  immutableSize?: boolean;
}): Promise<Response> {
  if (!opts.tenantId) throw new MissingTenantError();
  if (opts.ref.kind === "drive") {
    const cred = await credentialForTenant(opts.tenantId);
    return serveDriveFileWithRange({
      request: opts.request,
      cred,
      driveFileId: opts.ref.driveFileId,
      fileSize: opts.fileSize,
      contentType: opts.contentType,
      disposition: opts.disposition,
      cacheControl: opts.cacheControl,
      extraHeaders: opts.extraHeaders,
    });
  }
  const hostedKey = opts.ref.key;
  assertKeyForTenant(hostedKey, opts.tenantId);
  const store = await storeForRef(opts.ref, opts.tenantId);
  // A zero/absent recorded size falls back to the head even when the caller
  // opted out of it: serveByteRange answers 502 on a non-positive total, and a
  // row repaired without a size should still serve rather than fail.
  const totalSize =
    opts.immutableSize && opts.fileSize > 0
      ? opts.fileSize
      : (await store.head(hostedKey)).size || opts.fileSize;
  return serveByteRange({
    method: opts.request.method,
    rangeHeader: opts.request.headers.get("range"),
    totalSize,
    contentType: opts.contentType,
    headers: {
      "Content-Disposition": opts.disposition,
      "Cache-Control": opts.cacheControl,
      "X-Content-Type-Options": "nosniff",
      ...opts.extraHeaders,
    },
    openRange: async (range) => store.getStream(hostedKey, range),
  });
}

export function hostedRowValues(placement: Extract<FilePlacement, { kind: "hosted" }>, size: number) {
  return {
    driveFileId: null as string | null,
    storageKey: placement.key,
    storageProvider: placement.provider,
    url: null as string | null,
    fileSize: size,
  };
}

export function driveRowValues(driveFileId: string, size: number, webViewLink: string | null) {
  return {
    driveFileId,
    storageKey: null as string | null,
    storageProvider: null as string | null,
    url: webViewLink,
    fileSize: size,
  };
}

/** Drive id only — keep storageKey so a crash before the hosted delete is resumable. */
export function driveMigrateCommitValues(
  driveFileId: string,
  size: number,
  webViewLink: string | null
) {
  return {
    driveFileId,
    url: webViewLink,
    fileSize: size,
  };
}

export function clearHostedColumns() {
  return {
    storageKey: null as string | null,
    storageProvider: null as string | null,
  };
}
