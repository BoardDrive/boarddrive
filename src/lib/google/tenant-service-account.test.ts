import { describe, expect, it } from "vitest";
import { clientEmailOf, isUsable } from "./tenant-service-account";

/**
 * A district's own Drive service account.
 *
 * Two questions matter here, and both are about failing in the safe direction.
 *
 * `clientEmailOf` is the gate on what gets stored: a key that is malformed,
 * or is some other kind of Google credential, has to be rejected while an
 * admin is looking at the paste box. Accept it and the failure resurfaces
 * later as every Drive call in that district breaking at once, with nothing
 * pointing at the cause.
 *
 * `isUsable` decides whether live traffic routes to that key. A stored key is
 * not a working key — the district still has to add the account to their
 * Shared Drive by hand, and until that happens every call under it would 404.
 * So "stored" and "proven" are deliberately different states.
 */

const KEY = {
  type: "service_account",
  project_id: "boarddrive-123",
  private_key_id: "abc",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n",
  client_email: "district-a@boarddrive-123.iam.gserviceaccount.com",
  client_id: "12345",
};

/** The key minus one field, for the "half a credential" cases. */
function without(field: keyof typeof KEY): Partial<typeof KEY> {
  const copy: Partial<typeof KEY> = { ...KEY };
  delete copy[field];
  return copy;
}

describe("clientEmailOf", () => {
  it("pulls the address out of a well-formed key", () => {
    expect(clientEmailOf(JSON.stringify(KEY))).toBe(
      "district-a@boarddrive-123.iam.gserviceaccount.com"
    );
  });

  it("tolerates a private_key whose newlines were mangled on paste", () => {
    // Vercel and Railway both do this; ./credentials.ts carries the same
    // fallback, so the paste box must not be stricter than the reader.
    const mangled = JSON.stringify(KEY).replace(/\\n/g, "\n");
    expect(clientEmailOf(mangled)).toBe(KEY.client_email);
  });

  it("rejects text that is not JSON", () => {
    expect(() => clientEmailOf("not a key")).toThrow(/valid JSON/);
  });

  it("rejects an OAuth client secret, which is the easy thing to paste by mistake", () => {
    const oauthClient = JSON.stringify({
      web: { client_id: "x.apps.googleusercontent.com", client_secret: "shh" },
    });
    expect(() => clientEmailOf(oauthClient)).toThrow(/not a service account key/);
  });

  it("rejects a service account key with no client_email", () => {
    expect(() => clientEmailOf(JSON.stringify(without("client_email")))).toThrow(
      /no client_email/
    );
  });

  it("rejects a key stripped of its private_key", () => {
    // Google's console offers a JSON download and a metadata view that looks
    // similar; only one of them can actually sign a token.
    expect(() => clientEmailOf(JSON.stringify(without("private_key")))).toThrow(
      /no private_key/
    );
  });
});

describe("isUsable", () => {
  const info = (verifiedAt: string | null) => ({
    clientEmail: KEY.client_email,
    addedAt: "2026-08-08T00:00:00.000Z",
    verifiedAt,
    shareGroupEmail: null,
    shareGroupId: null,
    federated: false,
  });

  it("is false when the district has no account of its own", () => {
    expect(isUsable(null)).toBe(false);
  });

  it("is false for a key that has been stored but never proven", () => {
    // The district has not added it to their Shared Drive yet. Routing traffic
    // here would 404 every attachment in the district.
    expect(isUsable(info(null))).toBe(false);
  });

  it("is true once a write has succeeded under it", () => {
    expect(isUsable(info("2026-08-08T00:05:00.000Z"))).toBe(true);
  });
});
