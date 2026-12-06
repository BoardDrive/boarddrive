import crypto from "node:crypto";

/**
 * Symmetric encryption for the secrets the control DB holds on behalf of
 * tenants. AES-256-GCM with a key from the TENANT_DB_CRED_KEY env var
 * (32 bytes, base64). Generate a key with:
 *
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 *
 * Three things are encrypted with it, despite the env var's name:
 *  - tenant database connection strings (tenants.connectionStringEncrypted)
 *  - per-district Drive service account keys (tenants.driveServiceAccount)
 *  - legacy pre-pivot LITE Drive refresh tokens (tenants.liteDrive)
 *
 * The last means a LITE district needs this key even though it has no tenant
 * database at all — which is why the error below does not mention one.
 *
 * Stored format: "v1:<base64 iv>:<base64 auth tag>:<base64 ciphertext>"
 *
 * ── Rotation ────────────────────────────────────────────────────────────
 *
 * Set TENANT_DB_CRED_KEY_OLD alongside the new TENANT_DB_CRED_KEY and reads
 * transparently fall back to the old key, while every write uses the new one.
 * That overlap is what makes rotation a background job instead of an outage:
 * both generations of ciphertext are readable at once, so the fleet can be
 * re-encrypted while the app serves traffic.
 *
 *   1. Set TENANT_DB_CRED_KEY_OLD = current key, TENANT_DB_CRED_KEY = new key
 *   2. Deploy
 *   3. npx tsx scripts/rotate-secret-box-key.ts
 *   4. Remove TENANT_DB_CRED_KEY_OLD, deploy again
 *
 * Without the fallback, step 2 would make every tenant unreachable until the
 * re-encryption finished, and any secret with no external source of truth
 * (a district's Drive service account key) would be lost outright — the
 * rotate-key path in tenant-service-account.ts needs the OLD key to read the
 * key it is replacing, so it fails closed once the key is gone.
 */

const VERSION = "v1";

/**
 * Parse one key, naming the env var in any failure. Three forms:
 *   - 32 bytes, base64 (the hosted product's form; 44 characters);
 *   - 64 hex characters (`openssl rand -hex 32`);
 *   - any other passphrase of at least 32 characters, stretched to 32 bytes
 *     with SHA-256. For a district typing a value into the Deploy button's
 *     form, where running a command to generate one is the hard part. A long
 *     random passphrase has plenty of entropy for this; a typo is caught on
 *     the first read, which fails GCM authentication rather than guessing.
 */
export function parseKeyMaterial(raw: string, varName: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return Buffer.from(trimmed, "hex");
  // Every value the base64-only parser accepted still decodes the same way.
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 32) return decoded;
  if (trimmed.length >= MIN_PASSPHRASE_LENGTH) {
    return crypto.createHash("sha256").update(`boarddrive-secret-box:${trimmed}`).digest();
  }
  throw new Error(
    `${varName} must be 32 bytes, base64-encoded, 64 hex characters, or a passphrase of at least ` +
      `${MIN_PASSPHRASE_LENGTH} characters`
  );
}

const MIN_PASSPHRASE_LENGTH = 32;

function primaryKey(): Buffer {
  const raw = process.env.TENANT_DB_CRED_KEY;
  if (!raw) {
    throw new Error(
      "TENANT_DB_CRED_KEY is not set — required to encrypt/decrypt tenant secrets " +
        "(database connection strings, Drive service account keys, and LITE districts' Drive tokens)"
    );
  }
  return parseKeyMaterial(raw, "TENANT_DB_CRED_KEY");
}

/** The previous key during a rotation overlap, or null when none is set. */
export function previousKey(): Buffer | null {
  const raw = process.env.TENANT_DB_CRED_KEY_OLD;
  if (!raw) return null;
  return parseKeyMaterial(raw, "TENANT_DB_CRED_KEY_OLD");
}

/** Encrypt with an explicit key. Used by the rotation script, which holds two. */
export function encryptSecretWith(key: Buffer, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/**
 * Decrypt with an explicit key. Throws if the key is wrong — GCM's auth tag
 * makes that reliable, which is what lets callers *try* a key and treat the
 * throw as "not this one" rather than guessing from the plaintext.
 */
export function decryptSecretWith(key: Buffer, stored: string): string {
  const [version, ivB64, tagB64, ctB64] = stored.split(":");
  if (version !== VERSION || !ivB64 || !tagB64 || !ctB64) {
    throw new Error("Malformed encrypted secret (expected v1:iv:tag:ciphertext)");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/** Encrypt for storage. Always uses the current key, never the old one. */
export function encryptSecret(plaintext: string): string {
  return encryptSecretWith(primaryKey(), plaintext);
}

/**
 * Decrypt from storage, accepting either key during a rotation overlap.
 *
 * The old key is tried only after the current one fails, so a fully rotated
 * fleet never pays for the fallback, and a half-rotated one keeps working.
 */
export function decryptSecret(stored: string): string {
  try {
    return decryptSecretWith(primaryKey(), stored);
  } catch (err) {
    const old = previousKey();
    if (!old) throw err;
    try {
      return decryptSecretWith(old, stored);
    } catch {
      // Report against the current key: the old one is the fallback, and
      // saying "neither key worked" is more useful than either alone.
      throw new Error(
        "Could not decrypt a tenant secret with TENANT_DB_CRED_KEY or " +
          "TENANT_DB_CRED_KEY_OLD — the value predates both keys, or the wrong " +
          "key is deployed. See scripts/rotate-secret-box-key.ts."
      );
    }
  }
}
