import { describe, expect, it, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import {
  encryptSecret,
  decryptSecret,
  encryptSecretWith,
  decryptSecretWith,
  parseKeyMaterial,
  previousKey,
} from "./secret-box";

/**
 * The property that makes rotating TENANT_DB_CRED_KEY survivable: during the
 * overlap, reads accept EITHER key while writes only ever use the new one.
 *
 * Both halves matter, and the second is the easy one to get wrong. If writes
 * could land under the old key, the fleet would never converge — the rotation
 * script would re-encrypt rows that live traffic kept putting back, and
 * removing the old key later would strand whatever was written last.
 *
 * Rotation is otherwise destructive rather than merely disruptive: a
 * district's Drive service account key has no external source of truth, and
 * the code that replaces one has to read the existing key first, so it fails
 * closed once the key that encrypted it is gone.
 */

const KEY_A = crypto.randomBytes(32).toString("base64");
const KEY_B = crypto.randomBytes(32).toString("base64");

const saved = { ...process.env };

beforeEach(() => {
  delete process.env.TENANT_DB_CRED_KEY;
  delete process.env.TENANT_DB_CRED_KEY_OLD;
});

afterEach(() => {
  process.env = { ...saved };
});

describe("secret-box round trip", () => {
  it("encrypts and decrypts under the configured key", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    expect(decryptSecret(encryptSecret("postgres://u:p@host/db"))).toBe(
      "postgres://u:p@host/db"
    );
  });

  it("uses a fresh IV per value, so equal plaintexts differ as ciphertext", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    expect(encryptSecret("same")).not.toBe(encryptSecret("same"));
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => parseKeyMaterial("c2hvcnQ=", "TENANT_DB_CRED_KEY")).toThrow(
      /must be 32 bytes/
    );
  });

  it("refuses to decrypt tampered ciphertext", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    const parts = encryptSecret("secret").split(":");
    const ct = Buffer.from(parts[3], "base64");
    ct[0] ^= 0xff;
    parts[3] = ct.toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });
});

describe("rotation overlap", () => {
  it("reads a value written under the old key once OLD is set", () => {
    // Written before the rotation…
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    const legacy = encryptSecret("postgres://old");

    // …and read after it, with both keys live.
    process.env.TENANT_DB_CRED_KEY = KEY_B;
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_A;
    expect(decryptSecret(legacy)).toBe("postgres://old");
  });

  it("still reads values written under the new key", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_B;
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_A;
    expect(decryptSecret(encryptSecret("fresh"))).toBe("fresh");
  });

  it("writes ONLY under the new key, so the fleet converges", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_B;
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_A;
    const written = encryptSecret("written during overlap");

    // Retiring the old key must not strand anything written during overlap.
    delete process.env.TENANT_DB_CRED_KEY_OLD;
    expect(decryptSecret(written)).toBe("written during overlap");
  });

  it("fails clearly when neither key fits", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    const orphan = encryptSecret("encrypted under a third key");

    process.env.TENANT_DB_CRED_KEY = KEY_B;
    process.env.TENANT_DB_CRED_KEY_OLD = crypto.randomBytes(32).toString("base64");
    expect(() => decryptSecret(orphan)).toThrow(/TENANT_DB_CRED_KEY_OLD/);
  });

  it("surfaces the original failure when no old key is configured", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_A;
    const value = encryptSecret("x");
    process.env.TENANT_DB_CRED_KEY = KEY_B;
    expect(() => decryptSecret(value)).toThrow();
    expect(previousKey()).toBeNull();
  });
});

describe("explicit-key helpers", () => {
  it("let a caller hold both keys at once, which the env-based API cannot", () => {
    const a = parseKeyMaterial(KEY_A, "old");
    const b = parseKeyMaterial(KEY_B, "new");
    const underA = encryptSecretWith(a, "payload");

    expect(decryptSecretWith(a, underA)).toBe("payload");
    expect(() => decryptSecretWith(b, underA)).toThrow();

    // The re-encrypt step the rotation script performs.
    const underB = encryptSecretWith(b, decryptSecretWith(a, underA));
    expect(decryptSecretWith(b, underB)).toBe("payload");
  });
});
