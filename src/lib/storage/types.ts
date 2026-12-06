/**
 * Thrown when a hosted-storage operation runs without a tenant context.
 * Lives here (a leaf module with no imports) rather than in ./tenant, which
 * pulls @/lib/tenant → control DB → pg — a chain the client upload path must
 * never drag into the browser bundle.
 */
export class MissingTenantError extends Error {
  constructor() {
    super("Tenant context is required for hosted file storage");
    this.name = "MissingTenantError";
  }
}

/**
 * Where a hosted row's bytes live. `neon` — a bucket in the district's own Neon
 * project — is the only one district files are written to or read from.
 *
 * `vercel_blob` stays in the list so a row written before the move still
 * classifies as a stored file (see fileRef) and answers "not available" rather
 * than being silently reclassified as a link or an empty row. No real district
 * has such rows; test districts may.
 */
/**
 * Thrown when a district has no hosted storage to read or write — no bucket on
 * record (a region without Neon object storage, or a local tenant with no store
 * configured), or a row written to a backend district files no longer use.
 *
 * A supported state, not a bug: routes map it to the same 503 as
 * `hostedStorageUnavailableResponse()`, and the district uses Google Drive.
 */
export class HostedStorageUnavailableError extends Error {
  constructor(message = "Hosted file storage is not available for this district") {
    super(message);
    this.name = "HostedStorageUnavailableError";
  }
}

export const STORAGE_PROVIDERS = ["neon", "vercel_blob", "s3", "r2"] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

export const FILE_WRITES_TO = ["hosted", "drive"] as const;
export type FileWritesTo = (typeof FILE_WRITES_TO)[number];

export const DEFAULT_STORAGE_PROVIDER: StorageProvider = "neon";

export type FileRef =
  | { kind: "drive"; driveFileId: string }
  | { kind: "hosted"; provider: StorageProvider; key: string }
  | { kind: "link"; url: string }
  | { kind: "html" }
  | null;

export type StoredFileRef = Extract<FileRef, { kind: "drive" } | { kind: "hosted" }>;

export type FileRow = {
  driveFileId?: string | null;
  storageKey?: string | null;
  storageProvider?: string | null;
  url?: string | null;
  htmlContent?: string | null;
  mimeType?: string | null;
};

export function isStorageProvider(value: string | null | undefined): value is StorageProvider {
  return (STORAGE_PROVIDERS as readonly string[]).includes(value ?? "");
}

export function isFileWritesTo(value: string | null | undefined): value is FileWritesTo {
  return value === "hosted" || value === "drive";
}

export function isStoredFile(ref: FileRef): ref is StoredFileRef {
  return ref?.kind === "drive" || ref?.kind === "hosted";
}
