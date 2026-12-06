import { describe, expect, it, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import { encryptSecretWith, parseKeyMaterial } from "./secret-box";
import {
  classifySecret,
  rewriteJson,
  loadRotationKeys,
  emptyTally,
  type Keys,
} from "./rotate-secret-box";

/**
 * The rotation walks arbitrary JSON rather than reaching for known field
 * paths, because the control DB's nested secrets have already changed shape
 * once (driveServiceAccount arrived after liteDrive) and a hard-coded path
 * silently skips whatever comes next — during the one operation where a skip
 * means an unrecoverable secret.
 *
 * That only works if "does this key decrypt it" is a reliable question. GCM's
 * auth tag makes it one, which is what these tests pin down: a string that
 * merely looks like ciphertext is left alone, and a real secret under a third
 * key is reported rather than mangled.
 */

const KEY_OLD = crypto.randomBytes(32).toString("base64");
const KEY_NEW = crypto.randomBytes(32).toString("base64");
const KEY_THIRD = crypto.randomBytes(32).toString("base64");

const keys: Keys = {
  oldKey: parseKeyMaterial(KEY_OLD, "old"),
  newKey: parseKeyMaterial(KEY_NEW, "new"),
};
const thirdKey = parseKeyMaterial(KEY_THIRD, "third");

describe("classifySecret", () => {
  it("re-encrypts a value held under the old key", () => {
    const { fate, next } = classifySecret(
      encryptSecretWith(keys.oldKey, "postgres://x"),
      keys
    );
    expect(fate).toBe("rotated");
    expect(next).toBeDefined();
  });

  it("leaves a value already under the new key alone", () => {
    const { fate, next } = classifySecret(
      encryptSecretWith(keys.newKey, "postgres://x"),
      keys
    );
    expect(fate).toBe("already");
    expect(next).toBeUndefined();
  });

  it("reports a value under a third key instead of touching it", () => {
    const { fate } = classifySecret(encryptSecretWith(thirdKey, "stranded"), keys);
    expect(fate).toBe("orphaned");
  });

  it("ignores strings that are not ciphertext", () => {
    for (const plain of [
      "alpha@proj.iam.gserviceaccount.com",
      "2026-08-01T00:00:00Z",
      "",
      "fld_1abcDEF",
    ]) {
      expect(classifySecret(plain, keys).fate).toBe("notCiphertext");
    }
  });

  it("does not mistake a lookalike for ciphertext", () => {
    // Right prefix, right shape, not ours — the auth tag is what decides.
    expect(classifySecret("v1:aaa:bbb:ccc", keys).fate).toBe("orphaned");
    expect(classifySecret("v1-not-a-secret", keys).fate).toBe("notCiphertext");
  });
});

describe("rewriteJson", () => {
  it("rotates a secret nested at an unknown depth", () => {
    const blob = {
      version: 1,
      clientEmail: "alpha@proj.iam.gserviceaccount.com",
      keyEncrypted: encryptSecretWith(keys.oldKey, '{"private_key":"AAA"}'),
      nested: { deeper: [{ token: encryptSecretWith(keys.oldKey, "1//0gToken") }] },
    };
    const tally = emptyTally();
    const out = rewriteJson(blob, keys, tally) as typeof blob;

    expect(tally.rotated).toBe(2);
    // Untouched fields survive verbatim — this rewrites secrets, not records.
    expect(out.clientEmail).toBe(blob.clientEmail);
    expect(out.version).toBe(1);
    expect(out.keyEncrypted).not.toBe(blob.keyEncrypted);
    expect(classifySecret(out.keyEncrypted, keys).fate).toBe("already");
    expect(classifySecret(out.nested.deeper[0].token, keys).fate).toBe("already");
  });

  it("is a no-op on an already-rotated blob", () => {
    const blob = { keyEncrypted: encryptSecretWith(keys.newKey, "payload") };
    const tally = emptyTally();
    const out = rewriteJson(blob, keys, tally);

    expect(tally).toEqual({ already: 1, rotated: 0, orphaned: 0 });
    expect(JSON.stringify(out)).toBe(JSON.stringify(blob));
  });

  it("preserves an orphaned secret rather than dropping it", () => {
    const blob = { keyEncrypted: encryptSecretWith(thirdKey, "stranded") };
    const tally = emptyTally();
    const out = rewriteJson(blob, keys, tally) as typeof blob;

    expect(tally.orphaned).toBe(1);
    expect(out.keyEncrypted).toBe(blob.keyEncrypted);
  });

  it("handles nulls, numbers, and arrays without disturbing them", () => {
    const blob = { a: null, b: 42, c: [1, "x", null], d: true };
    const tally = emptyTally();
    expect(rewriteJson(blob, keys, tally)).toEqual(blob);
    expect(tally).toEqual(emptyTally());
  });
});

describe("loadRotationKeys", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    delete process.env.TENANT_DB_CRED_KEY;
    delete process.env.TENANT_DB_CRED_KEY_OLD;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("requires the key being retired", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_NEW;
    expect(() => loadRotationKeys()).toThrow(/TENANT_DB_CRED_KEY_OLD/);
  });

  it("requires the new key", () => {
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_OLD;
    expect(() => loadRotationKeys()).toThrow(/TENANT_DB_CRED_KEY \(the new key\)/);
  });

  it("refuses when both keys are the same", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_NEW;
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_NEW;
    expect(() => loadRotationKeys()).toThrow(/same key/);
  });

  it("loads both when correctly configured", () => {
    process.env.TENANT_DB_CRED_KEY = KEY_NEW;
    process.env.TENANT_DB_CRED_KEY_OLD = KEY_OLD;
    const loaded = loadRotationKeys();
    expect(loaded.newKey.equals(keys.newKey)).toBe(true);
    expect(loaded.oldKey.equals(keys.oldKey)).toBe(true);
  });
});

describe("parseKeyMaterial formats", () => {
  it("accepts the same key as base64 or as 64 hex characters", () => {
    const raw = crypto.randomBytes(32);
    expect(parseKeyMaterial(raw.toString("base64"), "k").equals(raw)).toBe(true);
    expect(parseKeyMaterial(raw.toString("hex"), "k").equals(raw)).toBe(true);
    expect(parseKeyMaterial(raw.toString("hex").toUpperCase() + "\n", "k").equals(raw)).toBe(true);
  });
  it("stretches a long passphrase, the same way every time", () => {
    const phrase = "correct horse battery staple lincoln unified";
    const a = parseKeyMaterial(phrase, "k");
    expect(a.length).toBe(32);
    expect(parseKeyMaterial(phrase, "k").equals(a)).toBe(true);
    expect(parseKeyMaterial(phrase + "!", "k").equals(a)).toBe(false);
  });
  it("refuses a short value", () => {
    expect(() => parseKeyMaterial("abc", "k")).toThrow(/32 bytes/);
    expect(() => parseKeyMaterial("a".repeat(31), "k")).toThrow(/at least 32/);
  });
});
