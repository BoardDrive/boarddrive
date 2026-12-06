import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { encryptSecret, decryptSecret } from "@/lib/db/secret-box";

/**
 * A district's own Google service account for Drive.
 *
 * **This is the only module that may touch `tenants.drive_service_account`.**
 * One accessor with a mandatory `tenantId`, mirroring how `getTenantDb(tenantId)`
 * centralises the database boundary — because this is tenant-scoped data in a
 * SHARED table (the control DB), which is the bug class the per-tenant-database
 * architecture otherwise eliminates. A query that forgot the tenant predicate here would hand one
 * district another's Drive key.
 *
 * The key JSON is encrypted at rest with the same `secret-box` used for tenant
 * connection strings, and leaves this module in plaintext only as credentials
 * handed to Google.
 *
 * Drive only. `getCloudPlatformAuth()` (Document AI OCR) and `src/ee/ai/tts.ts`
 * deliberately stay on the platform key: they are Google *Cloud* services
 * billed to our own project, unrelated to whose Drive is being read.
 */

/**
 * Shape stored in the column. Versioned so a later change can migrate it.
 *
 * **v1 holds a key; v2 holds none.** A v2 district's Drive traffic authenticates
 * by impersonating `clientEmail` through Workload Identity Federation
 * (./federation.ts), so there is nothing here to leak and nothing to rotate.
 * Both versions are readable at once on purpose: the fleet converts one district
 * at a time (scripts/backfill-drive-federation.ts), and until the last v1
 * district flips, `getServiceAccountCredential` has to answer for both.
 */
interface StoredServiceAccount {
  version: 1 | 2;
  /**
   * Identifies this particular install, so a probe can only verify the key it
   * actually tested. Two overlapping saves would otherwise let key A's
   * successful probe stamp key B as verified, routing a district's Drive
   * traffic to a credential nothing ever proved.
   */
  installId: string;
  /**
   * secret-box ciphertext of the service account key JSON. Never log this.
   * Null on v2 — a federated district has no key material anywhere.
   */
  keyEncrypted: string | null;
  /** `client_email` from the key, so settings can show which account is in use. */
  clientEmail: string;
  addedAt: string;
  /**
   * When a write to this district's Drive last succeeded with this key.
   *
   * Null means "stored but never proven". Nothing should route a district's
   * traffic to an unproven key: the district still has to add the account to
   * their Shared Drive by hand, and until they do, every Drive call under it
   * would 404.
   */
  verifiedAt: string | null;
  /** Human share address — Workspace group email districts add to Shared Drive. */
  shareGroupEmail?: string;
  /** Admin SDK group id for cleanup. */
  shareGroupId?: string;
}

/** What callers outside this module may see — no secret material. */
export interface ServiceAccountInfo {
  clientEmail: string;
  addedAt: string;
  verifiedAt: string | null;
  shareGroupEmail: string | null;
  shareGroupId: string | null;
  /** True when this district authenticates by federation rather than a key. */
  federated: boolean;
}

/**
 * Everything auth needs to act as this district, in one read.
 *
 * Returned by the module that owns the column rather than assembled by
 * `getDriveAuthFor` from two accessors, so the mode and the material can never
 * disagree — a district read as "federated" here is one whose key was never
 * decrypted, because for v2 there is none to decrypt.
 */
export type ServiceAccountCredential =
  | { mode: "federated"; clientEmail: string }
  | { mode: "key"; clientEmail: string; keyJson: string };

function parse(value: unknown): StoredServiceAccount | null {
  // Fail closed on anything unexpected. A malformed blob means "not
  // configured", never "configured with unknown settings" — the latter would
  // authenticate as whatever a corrupted key happened to decode to.
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 && v.version !== 2) return null;
  // v1 is defined by its key and v2 by the absence of one, so each version's
  // load-bearing field is required. A v2 blob with no clientEmail names nobody
  // to impersonate, which is exactly as unusable as a v1 blob with no key.
  const version = v.version;
  const hasKey = typeof v.keyEncrypted === "string" && !!v.keyEncrypted;
  if (version === 1 && !hasKey) return null;
  if (version === 2 && (typeof v.clientEmail !== "string" || !v.clientEmail)) return null;
  return {
    version,
    keyEncrypted: version === 1 ? (v.keyEncrypted as string) : null,
    // Blobs written before installId existed simply never match a probe token,
    // so they stay unverified rather than being verified by the wrong write.
    installId: typeof v.installId === "string" ? v.installId : "",
    clientEmail: typeof v.clientEmail === "string" ? v.clientEmail : "",
    addedAt: typeof v.addedAt === "string" ? v.addedAt : "",
    verifiedAt: typeof v.verifiedAt === "string" ? v.verifiedAt : null,
    shareGroupEmail: typeof v.shareGroupEmail === "string" ? v.shareGroupEmail : undefined,
    shareGroupId: typeof v.shareGroupId === "string" ? v.shareGroupId : undefined,
  };
}

function toInfo(stored: StoredServiceAccount): ServiceAccountInfo {
  return {
    clientEmail: stored.clientEmail,
    addedAt: stored.addedAt,
    verifiedAt: stored.verifiedAt,
    shareGroupEmail: stored.shareGroupEmail ?? null,
    shareGroupId: stored.shareGroupId ?? null,
    federated: stored.version === 2,
  };
}

async function load(tenantId: string): Promise<StoredServiceAccount | null> {
  const row = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { driveServiceAccount: true },
  });
  return parse(row?.driveServiceAccount);
}

/**
 * Whether this district's Drive traffic should use its own account.
 *
 * Requires a *verified* key, not merely a stored one — see `verifiedAt`.
 */
export function isUsable(info: ServiceAccountInfo | null): boolean {
  return !!info && !!info.verifiedAt;
}

/** Whether this district has its own Drive account, without exposing the key. */
export async function getServiceAccountInfo(
  tenantId: string
): Promise<ServiceAccountInfo | null> {
  const stored = await load(tenantId);
  if (!stored) return null;
  return toInfo(stored);
}

export async function getServiceAccountInstallId(tenantId: string): Promise<string | null> {
  const stored = await load(tenantId);
  return stored?.installId || null;
}

/**
 * The decrypted key JSON, for building auth. Never let this reach a client.
 *
 * Null for a federated district — there is no key, which is the point. Callers
 * that need one (key rotation) must say so with a message about federation
 * rather than reporting a missing key.
 */
export async function getServiceAccountKey(tenantId: string): Promise<string | null> {
  const stored = await load(tenantId);
  if (!stored?.keyEncrypted) return null;
  return decryptSecret(stored.keyEncrypted);
}

/**
 * How this district authenticates, and with what — the one read `getDriveAuthFor`
 * makes per Drive call.
 */
export async function getServiceAccountCredential(
  tenantId: string
): Promise<ServiceAccountCredential | null> {
  const stored = await load(tenantId);
  if (!stored) return null;
  if (stored.version === 2) {
    return { mode: "federated", clientEmail: stored.clientEmail };
  }
  if (!stored.keyEncrypted) return null;
  return {
    mode: "key",
    clientEmail: stored.clientEmail,
    keyJson: decryptSecret(stored.keyEncrypted),
  };
}

/**
 * Store a key for this district, replacing any existing one.
 *
 * Deliberately resets `verifiedAt`: a new key has not been proven against the
 * district's Shared Drive, and carrying the old timestamp forward would route
 * live traffic to a credential that may not be a member yet.
 *
 * Throws on a key that isn't service account JSON, so the failure lands on the
 * admin pasting it rather than on the next upload.
 */
export async function setServiceAccount(
  tenantId: string,
  keyJson: string
): Promise<{ info: ServiceAccountInfo; installId: string }> {
  const previous = await load(tenantId);
  const clientEmail = clientEmailOf(keyJson);
  const sameAccount = previous?.clientEmail === clientEmail;
  const stored: StoredServiceAccount = {
    version: 1,
    installId: randomUUID(),
    keyEncrypted: encryptSecret(keyJson),
    clientEmail,
    addedAt: new Date().toISOString(),
    verifiedAt: null,
    shareGroupEmail: sameAccount ? previous?.shareGroupEmail : undefined,
    shareGroupId: sameAccount ? previous?.shareGroupId : undefined,
  };
  await getControlDb()
    .update(tenants)
    .set({ driveServiceAccount: stored })
    .where(eq(tenants.id, tenantId));
  return {
    info: toInfo(stored),
    installId: stored.installId,
  };
}

/**
 * Record this district as federated — no key, just the address to impersonate.
 *
 * `preserveVerification` is the whole difference between the two callers, and
 * getting it wrong is an outage either way:
 *
 *  - **Provisioning a new district** passes false. Nothing has proven this
 *    account can write to a Shared Drive it has probably not been added to yet,
 *    and `verifiedAt` means exactly that proof.
 *  - **Converting an existing district** (scripts/backfill-drive-federation.ts)
 *    passes true. The district's Drive grants membership to the ADDRESS, which
 *    is unchanged, so the access this attests is unchanged; resetting it would
 *    drop live traffic to the platform account — which for a district
 *    provisioned on its own key was never added to their drive, so every Drive
 *    call would 404. Same reasoning as the rollback in
 *    `rotateTenantServiceAccountKey`, and the conversion is ordered the same
 *    way: flip, prove, roll back on failure.
 *
 * Share-group metadata survives a conversion because the account is the same
 * account — only how we authenticate as it changed.
 */
export async function setFederatedServiceAccount(
  tenantId: string,
  clientEmail: string,
  { preserveVerification = false }: { preserveVerification?: boolean } = {}
): Promise<{ info: ServiceAccountInfo; installId: string }> {
  if (!clientEmail) throw new Error("A federated service account needs a client email.");
  const previous = await load(tenantId);
  const sameAccount = previous?.clientEmail === clientEmail;
  const stored: StoredServiceAccount = {
    version: 2,
    installId: randomUUID(),
    keyEncrypted: null,
    clientEmail,
    addedAt: previous?.addedAt || new Date().toISOString(),
    verifiedAt: preserveVerification && sameAccount ? (previous?.verifiedAt ?? null) : null,
    shareGroupEmail: sameAccount ? previous?.shareGroupEmail : undefined,
    shareGroupId: sameAccount ? previous?.shareGroupId : undefined,
  };
  await getControlDb()
    .update(tenants)
    .set({ driveServiceAccount: stored })
    .where(eq(tenants.id, tenantId));
  return { info: toInfo(stored), installId: stored.installId };
}

/**
 * Attach Workspace share-group metadata to the key identified by `installId`.
 *
 * Refuses (returns false) if a different key has landed since that install —
 * the same race guard as `markVerified`. Writing `{ ...stored }` without that
 * check would put an old private key back on the row.
 */
export async function setShareGroupMetadata(
  tenantId: string,
  shareGroupEmail: string,
  shareGroupId: string,
  installId: string
): Promise<boolean> {
  const stored = await load(tenantId);
  if (!stored || !stored.installId || stored.installId !== installId) return false;
  await getControlDb()
    .update(tenants)
    .set({
      driveServiceAccount: {
        ...stored,
        shareGroupEmail,
        shareGroupId,
      },
    })
    .where(eq(tenants.id, tenantId));
  return true;
}

export async function getShareGroupMetadata(
  tenantId: string
): Promise<{ shareGroupEmail: string | null; shareGroupId: string | null }> {
  const stored = await load(tenantId);
  if (!stored) return { shareGroupEmail: null, shareGroupId: null };
  return {
    shareGroupEmail: stored.shareGroupEmail ?? null,
    shareGroupId: stored.shareGroupId ?? null,
  };
}

/**
 * Record that a key has actually written to the district's Drive.
 *
 * Takes the `installId` from the save whose probe succeeded, and stamps nothing
 * if a different key has landed since. Without that check, two overlapping
 * saves let one key's passing probe verify the other — and the whole point of
 * `verifiedAt` is that it means *this* credential was proven.
 */
export async function markVerified(tenantId: string, installId: string): Promise<boolean> {
  const stored = await load(tenantId);
  if (!stored || !stored.installId || stored.installId !== installId) return false;
  await getControlDb()
    .update(tenants)
    .set({ driveServiceAccount: { ...stored, verifiedAt: new Date().toISOString() } })
    .where(eq(tenants.id, tenantId));
  return true;
}

/**
 * Stamp whatever key is stored right now as verified, on the strength of a
 * proof the caller just obtained — a real write to this district's Drive root
 * under that key.
 *
 * The installId-checked `markVerified` above is for the install-then-probe
 * flow, where the caller knows which key it tested because it just stored it.
 * This one is for a caller that finds a key already installed, proves it, and
 * has no installId in hand. It reads the current one, so it still cannot
 * verify a key that has since been replaced: a concurrent install changes
 * installId and the update below stamps that newer record only if it is still
 * the record we read.
 *
 * Returns false when there is nothing installed to stamp.
 */
export async function markVerifiedByProof(tenantId: string): Promise<boolean> {
  const stored = await load(tenantId);
  if (!stored?.installId) return false;
  return markVerified(tenantId, stored.installId);
}

/** Drop this district's key, falling back to the platform account. */
export async function clearServiceAccount(tenantId: string): Promise<void> {
  await getControlDb()
    .update(tenants)
    .set({ driveServiceAccount: null })
    .where(eq(tenants.id, tenantId));
}

/**
 * Pull `client_email` out of a service account key, validating it as we go.
 *
 * Same newline tolerance as `parseKey` in ./credentials.ts — Vercel and Railway
 * both mangle the `private_key` field on paste.
 */
export function clientEmailOf(keyJson: string): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(keyJson);
  } catch {
    try {
      parsed = JSON.parse(keyJson.replace(/(\r\n|\r|\n)/g, "\\n"));
    } catch {
      throw new Error("That is not valid JSON — paste the whole service account key file.");
    }
  }
  if (parsed.type !== "service_account") {
    throw new Error('That JSON is not a service account key (expected "type": "service_account").');
  }
  const email = parsed.client_email;
  if (typeof email !== "string" || !email) {
    throw new Error("That service account key has no client_email.");
  }
  if (typeof parsed.private_key !== "string" || !parsed.private_key) {
    throw new Error("That service account key has no private_key.");
  }
  return email;
}
