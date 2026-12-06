import { eq } from "drizzle-orm";
import { getControlDb } from "./control";
import { tenants } from "./control-schema";
import {
  decryptSecretWith,
  encryptSecretWith,
  parseKeyMaterial,
} from "./secret-box";

/**
 * Re-encrypt every control-DB secret from the old TENANT_DB_CRED_KEY to the
 * new one.
 *
 * Shared by the CLI (scripts/rotate-secret-box-key.ts) and the platform-admin
 * route, deliberately: two implementations of something that rewrites every
 * secret in the control database would drift, and the failure mode of drift
 * here is silent, unrecoverable data loss.
 *
 * Nothing in the returned report contains key material, ciphertext, or
 * decrypted plaintext — only counts and tenant slugs. The route exists so an
 * operator can rotate without ever handling the keys, which the response would
 * defeat if it echoed any of it back.
 *
 * See src/lib/db/secret-box.ts for why rotation needs the two-key overlap.
 */

export type RotationMode = "apply" | "dry-run" | "verify";

export interface Keys {
  oldKey: Buffer;
  newKey: Buffer;
}

/**
 * How one stored value relates to the two keys.
 *
 * `already` and `rotated` are both fine; `orphaned` is the one that needs a
 * human — it was encrypted under some third key, and retiring the old key
 * while it exists strands it permanently.
 */
export type Fate = "already" | "rotated" | "orphaned" | "notCiphertext";

export interface Tally {
  already: number;
  rotated: number;
  orphaned: number;
}

export interface TenantRotation extends Tally {
  slug: string;
}

export interface RotationReport {
  mode: RotationMode;
  tenants: TenantRotation[];
  totals: Tally;
  /** Slugs holding at least one secret readable under neither key. */
  orphanedTenants: string[];
  /** True only when nothing is left on the old key and nothing is orphaned. */
  safeToRetireOldKey: boolean;
}

export function emptyTally(): Tally {
  return { already: 0, rotated: 0, orphaned: 0 };
}

/**
 * Decide what to do with one stored value.
 *
 * GCM's auth tag makes "did this key decrypt it" a reliable question rather
 * than a guess, which is what lets the JSON walk below be safe: a field that
 * merely looks like ciphertext cannot be mistaken for one of ours.
 */
export function classifySecret(
  value: string,
  keys: Keys
): { fate: Fate; next?: string } {
  // Cheap structural check first — most jsonb fields are not ciphertext.
  if (!value.startsWith("v1:")) return { fate: "notCiphertext" };

  try {
    decryptSecretWith(keys.newKey, value);
    return { fate: "already" };
  } catch {
    /* not the new key — try the one being retired */
  }
  try {
    const plaintext = decryptSecretWith(keys.oldKey, value);
    return { fate: "rotated", next: encryptSecretWith(keys.newKey, plaintext) };
  } catch {
    return { fate: "orphaned" };
  }
}

/**
 * Walk any JSON value, re-encrypting every string that belongs to the old key.
 *
 * Deliberately shape-agnostic. `driveServiceAccount` keeps its ciphertext at
 * `.keyEncrypted` today and the legacy `liteDrive` blob has its own shape, but
 * hard-coding either means the next nested secret is silently skipped during a
 * rotation — the exact failure this is built to prevent.
 */
export function rewriteJson(node: unknown, keys: Keys, tally: Tally): unknown {
  if (typeof node === "string") {
    const { fate, next } = classifySecret(node, keys);
    if (fate === "already") tally.already++;
    if (fate === "orphaned") tally.orphaned++;
    if (fate === "rotated") {
      tally.rotated++;
      return next;
    }
    return node;
  }
  if (Array.isArray(node)) return node.map((n) => rewriteJson(n, keys, tally));
  if (node && typeof node === "object") {
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([k, v]) => [
        k,
        rewriteJson(v, keys, tally),
      ])
    );
  }
  return node;
}

/** Read both keys from the environment, with the guardrails a rotation needs. */
export function loadRotationKeys(): Keys {
  const rawNew = process.env.TENANT_DB_CRED_KEY;
  const rawOld = process.env.TENANT_DB_CRED_KEY_OLD;
  if (!rawNew) throw new Error("TENANT_DB_CRED_KEY (the new key) is not set");
  if (!rawOld) {
    throw new Error(
      "TENANT_DB_CRED_KEY_OLD (the key being retired) is not set. Set it to the " +
        "previous key before rotating — without it there is nothing to rotate from."
    );
  }
  const newKey = parseKeyMaterial(rawNew, "TENANT_DB_CRED_KEY");
  const oldKey = parseKeyMaterial(rawOld, "TENANT_DB_CRED_KEY_OLD");
  if (newKey.equals(oldKey)) {
    throw new Error(
      "TENANT_DB_CRED_KEY and TENANT_DB_CRED_KEY_OLD are the same key — nothing to do."
    );
  }
  return { oldKey, newKey };
}

/** The jsonb columns whose secrets are nested at shapes this code needn't know. */
const JSON_COLUMNS = ["driveServiceAccount", "liteDrive", "hostedStorage"] as const;

export async function rotateControlSecrets(opts?: {
  mode?: RotationMode;
  tenantSlug?: string;
}): Promise<RotationReport> {
  const mode = opts?.mode ?? "apply";
  const keys = loadRotationKeys();
  const db = getControlDb();
  const rows = await db.select().from(tenants);

  const results: TenantRotation[] = [];
  const totals = emptyTally();
  const orphanedTenants: string[] = [];

  for (const tenant of rows) {
    if (opts?.tenantSlug && tenant.slug !== opts.tenantSlug) continue;

    const tally = emptyTally();
    const update: Record<string, unknown> = {};

    if (tenant.connectionStringEncrypted) {
      const { fate, next } = classifySecret(tenant.connectionStringEncrypted, keys);
      if (fate === "already") tally.already++;
      if (fate === "orphaned") tally.orphaned++;
      if (fate === "rotated") {
        tally.rotated++;
        update.connectionStringEncrypted = next;
      }
    }

    for (const column of JSON_COLUMNS) {
      const value = tenant[column];
      if (value == null) continue;
      const before = JSON.stringify(value);
      const rewritten = rewriteJson(value, keys, tally);
      if (JSON.stringify(rewritten) !== before) update[column] = rewritten;
    }

    if (Object.keys(update).length > 0 && mode === "apply") {
      update.updatedAt = new Date();
      await db.update(tenants).set(update).where(eq(tenants.id, tenant.id));
    }

    totals.already += tally.already;
    totals.rotated += tally.rotated;
    totals.orphaned += tally.orphaned;
    if (tally.orphaned > 0) orphanedTenants.push(tenant.slug);

    results.push({ slug: tenant.slug, ...tally });
  }

  return {
    mode,
    tenants: results,
    totals,
    orphanedTenants,
    // After an apply, `rotated` counts what was just written, so the old key is
    // retired only once a fresh pass finds nothing left — which is what
    // `verify` is for. Orphans block it outright.
    safeToRetireOldKey:
      totals.orphaned === 0 && (mode === "verify" ? totals.rotated === 0 : false),
  };
}
