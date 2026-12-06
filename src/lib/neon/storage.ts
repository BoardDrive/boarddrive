import { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";
import type { HostedStorageConfig } from "@/lib/storage/tenant-storage-config";
import { neonFetch, neonRequest } from "./api";

/**
 * A district's hosted file storage: one bucket in its own Neon project, on the
 * project's default branch, reached through a credential minted for the app.
 *
 * Endpoint paths are from Neon's published API client
 * (@neondatabase/api-client, generated from the OpenAPI spec):
 *   GET  /projects/{p}/branches/{b}/storage       — usable? which S3 endpoint?
 *   GET  /projects/{p}/branches/{b}/buckets
 *   POST /projects/{p}/branches/{b}/buckets       — { name, access_level }
 *   POST /projects/{p}/branches/{b}/credentials   — secret returned ONCE
 *   DELETE /projects/{p}/branches/{b}/credentials/{token_id}
 *
 * Neon also auto-creates a "Default object storage credential" on every new
 * project, but its secret is never shown to the API caller, so the app mints
 * its own named one rather than trying to use it.
 */

/** One fixed bucket name per district — the endpoint is already branch-specific. */
const TENANT_BUCKET = "files";

/** Label on the credential this app mints, so it is recognisable in the Console. */
const CREDENTIAL_NAME = "boarddrive-app";

type BranchStorageState =
  | { available: true; endpoint: string; region: string; forcePathStyle: boolean }
  | { available: false; reason: string };

/**
 * Whether object storage is usable on a branch. A 404 is an answer, not an
 * error: its `reason` is one of `region_unavailable`, `org_not_entitled`,
 * `branch_directory_missing`, `branch_not_found`.
 */
export async function getBranchStorage(
  projectId: string,
  branchId: string
): Promise<BranchStorageState> {
  const path = `/projects/${projectId}/branches/${branchId}/storage`;
  const res = await neonRequest(path);
  if (res.ok) {
    const data = (await res.json()) as {
      enabled?: boolean;
      s3_endpoint: string;
      region: string;
      force_path_style?: boolean;
    };
    if (data.enabled === false) return { available: false, reason: "not_enabled" };
    return {
      available: true,
      endpoint: data.s3_endpoint,
      region: data.region,
      forcePathStyle: data.force_path_style !== false,
    };
  }
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as { reason?: string };
    return { available: false, reason: body.reason ?? "unknown" };
  }
  const text = await res.text().catch(() => "");
  throw new Error(`Neon API GET ${path} failed (${res.status}): ${text.slice(0, 500)}`);
}

/** Create the district's bucket unless it already exists. Idempotent. */
async function ensureBucket(projectId: string, branchId: string): Promise<void> {
  const base = `/projects/${projectId}/branches/${branchId}/buckets`;
  const res = await neonFetch(base);
  const data = (await res.json()) as { buckets?: { name: string }[] };
  if (data.buckets?.some((b) => b.name === TENANT_BUCKET)) return;
  await neonFetch(base, {
    method: "POST",
    body: JSON.stringify({ name: TENANT_BUCKET, access_level: "private" }),
  });
}

async function mintStorageCredential(
  projectId: string,
  branchId: string
): Promise<{ accessKeyId: string; secretAccessKey: string }> {
  const res = await neonFetch(`/projects/${projectId}/branches/${branchId}/credentials`, {
    method: "POST",
    body: JSON.stringify({
      name: CREDENTIAL_NAME,
      scopes: ["storage:read", "storage:write"],
      principal_type: "user",
    }),
  });
  const data = (await res.json()) as { token_id?: string; s3_secret_access_key?: string };
  if (!data.token_id || !data.s3_secret_access_key) {
    throw new Error("Neon did not return an S3 secret for the new storage credential");
  }
  return { accessKeyId: data.token_id, secretAccessKey: data.s3_secret_access_key };
}

/** Revoke a credential this app minted (e.g. one whose secret was lost). */
async function revokeStorageCredential(
  projectId: string,
  branchId: string,
  tokenId: string
): Promise<void> {
  await neonFetch(`/projects/${projectId}/branches/${branchId}/credentials/${tokenId}`, {
    method: "DELETE",
  });
}

/**
 * Let browsers PUT straight to the bucket with a presigned URL.
 *
 * Any origin, deliberately. CORS is not the access control here — every
 * request still needs a valid signature, and a signed URL is minted only by an
 * authenticated, tenant-checked route and expires in minutes. Listing origins
 * instead would break uploads the first time a district is reached from a new
 * custom domain, with nothing about the bucket to say why. ETag is exposed
 * because multipart completion needs each part's ETag in the browser.
 */
export async function applyBucketCors(config: HostedStorageConfig): Promise<void> {
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  await client.send(bucketCorsCommand(config.bucket));
}

function bucketCorsCommand(bucket: string): PutBucketCorsCommand {
  return new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: ["*"],
          AllowedMethods: ["PUT", "GET", "HEAD"],
          AllowedHeaders: ["*"],
          ExposeHeaders: ["ETag"],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  });
}

/** How long a brand-new branch may take to register with the storage service. */
const BRANCH_REGISTRATION_ATTEMPTS = 6;
const BRANCH_REGISTRATION_DELAY_MS = 2_000;

/**
 * Give a district's Neon project its hosted storage.
 *
 * Returns null — provision the district WITHOUT hosted storage — only for
 * `region_unavailable`: a known, supported state (the district uses Google
 * Drive). Every other failure throws, so the caller's error path deletes the
 * half-built project instead of registering a district whose storage silently
 * isn't there. `branch_directory_missing` right after project creation is
 * retried briefly: the storage service can lag the branch by a few seconds.
 */
export async function provisionTenantStorage(
  projectId: string,
  branchId: string,
  opts: { sleep?: (ms: number) => Promise<void> } = {}
): Promise<HostedStorageConfig | null> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  let state = await getBranchStorage(projectId, branchId);
  for (
    let attempt = 1;
    !state.available && state.reason === "branch_directory_missing" && attempt < BRANCH_REGISTRATION_ATTEMPTS;
    attempt++
  ) {
    await sleep(BRANCH_REGISTRATION_DELAY_MS);
    state = await getBranchStorage(projectId, branchId);
  }

  if (!state.available) {
    if (state.reason === "region_unavailable") {
      console.error(
        `[neon-storage] project ${projectId} is in a region without Neon object storage; ` +
          "the district is provisioned without hosted storage and will use Google Drive"
      );
      return null;
    }
    throw new Error(`Neon object storage is unavailable for project ${projectId}: ${state.reason}`);
  }

  await ensureBucket(projectId, branchId);
  const credential = await mintStorageCredential(projectId, branchId);
  const config: HostedStorageConfig = {
    endpoint: state.endpoint,
    region: state.region,
    bucket: TENANT_BUCKET,
    forcePathStyle: state.forcePathStyle,
    branchId,
    ...credential,
  };
  try {
    await applyBucketCors(config);
  } catch (err) {
    // The credential would otherwise outlive a provisioning run that failed.
    await revokeStorageCredential(projectId, branchId, credential.accessKeyId).catch((revokeErr) =>
      console.error("[neon-storage] could not revoke credential after CORS failure:", revokeErr)
    );
    throw err;
  }
  return config;
}

/**
 * Hosted storage for a LOCAL tenant (no Neon project): any S3-compatible store
 * named by env — a Neon test project's bucket, or MinIO. Tenants share it and
 * stay separated by their `tenants/{id}/` key prefix (assertKeyForTenant).
 * Null when not configured, which leaves local tenants Drive-only.
 */
export function localStorageConfigFromEnv(): HostedStorageConfig | null {
  const endpoint = process.env.LOCAL_STORAGE_ENDPOINT;
  const bucket = process.env.LOCAL_STORAGE_BUCKET;
  const accessKeyId = process.env.LOCAL_STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = process.env.LOCAL_STORAGE_SECRET;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    region: process.env.LOCAL_STORAGE_REGION || "us-east-1",
    bucket,
    // MinIO needs path style; some hosted S3 stores (Railway buckets) are
    // virtual-host only — set LOCAL_STORAGE_FORCE_PATH_STYLE=false for those.
    forcePathStyle: process.env.LOCAL_STORAGE_FORCE_PATH_STYLE !== "false",
    branchId: null,
    accessKeyId,
    secretAccessKey,
  };
}

/**
 * The object-storage credential Neon's Vercel integration puts on the project
 * itself: it creates a "Vercel Marketplace Object Storage" credential on the
 * branch and syncs it as the standard AWS_* variables. With these, a district's
 * own copy (single-project mode) gets file storage with no Neon API key at all.
 * Null unless the key pair, the endpoint and the region are all present.
 */
export function integrationStorageEnv(
  env: Record<string, string | undefined> = process.env
): { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; bucket: string | null } | null {
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
  const endpoint = (env.AWS_ENDPOINT_URL_S3 || env.AWS_ENDPOINT_URL)?.trim();
  const region = env.AWS_REGION?.trim();
  if (!accessKeyId || !secretAccessKey || !endpoint || !region) return null;
  const bucket = (env.NEON_STORAGE_BUCKET || env.S3_BUCKET || env.AWS_S3_BUCKET)?.trim() || null;
  return { endpoint, region, accessKeyId, secretAccessKey, bucket };
}

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === "NotFound" || e?.name === "NoSuchBucket" || e?.$metadata?.httpStatusCode === 404;
}

/**
 * Hosted storage from the integration's credential: the bucket it names, else
 * BoardDrive's own `files` bucket (created over S3 if it is not there yet),
 * with the same browser-upload CORS rule as a provisioned district.
 *
 * The credential is copied into the district's stored config like a minted
 * one. Rotating it in Neon therefore needs "Set up file storage" run again.
 */
export async function provisionStorageFromIntegrationEnv(
  env: Record<string, string | undefined> = process.env,
  makeClient: (config: HostedStorageConfig) => Pick<S3Client, "send"> = (c) =>
    new S3Client({
      region: c.region,
      endpoint: c.endpoint,
      forcePathStyle: c.forcePathStyle,
      credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    })
): Promise<HostedStorageConfig | null> {
  const found = integrationStorageEnv(env);
  if (!found) return null;
  const config: HostedStorageConfig = {
    endpoint: found.endpoint,
    region: found.region,
    bucket: found.bucket ?? TENANT_BUCKET,
    forcePathStyle: true,
    branchId: null,
    accessKeyId: found.accessKeyId,
    secretAccessKey: found.secretAccessKey,
  };
  const client = makeClient(config);
  try {
    await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
  } catch (err) {
    if (!isNotFound(err)) throw err;
    await client.send(new CreateBucketCommand({ Bucket: config.bucket }));
  }
  await client.send(bucketCorsCommand(config.bucket));
  return config;
}
