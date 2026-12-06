import { describe, expect, it } from "vitest";
import {
  redactSecretSettings,
  SECRET_SET_SENTINEL,
  SECRET_SETTING_KEYS,
} from "./platform-secrets";

/**
 * Platform settings are read back by the settings UI on every load. The keys
 * below are credentials with fleet-wide reach — `neonApiKey` can delete any
 * district's database, `googleServiceAccountKey` is a member of every
 * district's Shared Drive — so they must never appear in a response body.
 *
 * The second test is the one that protects the district: the form round-trips
 * whatever GET returned, so if the sentinel were ever treated as a real value
 * an untouched save would overwrite a live credential with it.
 */

describe("redactSecretSettings", () => {
  it("replaces every stored secret with the sentinel", () => {
    const rows = [...SECRET_SETTING_KEYS].map((key) => ({ key, value: "super-secret" }));
    const data = redactSecretSettings(rows);
    for (const key of SECRET_SETTING_KEYS) {
      expect(data[key]).toBe(SECRET_SET_SENTINEL);
    }
    expect(JSON.stringify(data)).not.toContain("super-secret");
  });

  it("passes non-secret settings through untouched", () => {
    const data = redactSecretSettings([
      { key: "aiModel", value: "claude-opus-5" },
      { key: "emailFrom", value: "board@example.org" },
    ]);
    expect(data.aiModel).toBe("claude-opus-5");
    expect(data.emailFrom).toBe("board@example.org");
  });

  it("distinguishes an unset secret from a set one", () => {
    const data = redactSecretSettings([{ key: "neonApiKey", value: "" }]);
    expect(data.neonApiKey).toBe("");
  });

  it("covers the credentials that reach other districts", () => {
    // Named explicitly so removing one from the set fails loudly here.
    expect(SECRET_SETTING_KEYS.has("neonApiKey")).toBe(true);
    expect(SECRET_SETTING_KEYS.has("googleServiceAccountKey")).toBe(true);
    expect(SECRET_SETTING_KEYS.has("googleClientSecret")).toBe(true);
  });
});
