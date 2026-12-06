import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { decodeSignupIdentity, encodeSignupIdentity } from "./identity";

const IDENTITY = {
  email: "secretary@d901.org",
  name: "Sam Secretary",
  domain: "d901.org",
  hd: "d901.org",
  exp: Math.floor(Date.now() / 1000) + 600,
};

describe("signup identity cookie", () => {
  const original = process.env.AUTH_SECRET;
  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret";
  });
  afterEach(() => {
    process.env.AUTH_SECRET = original;
  });

  it("round-trips an identity", () => {
    expect(decodeSignupIdentity(encodeSignupIdentity(IDENTITY))).toEqual(IDENTITY);
  });

  it("rejects a tampered payload", () => {
    // The whole point of signing: the email seeded as a district's SUPERUSER
    // must be the one that completed OAuth, not one the client swapped in.
    const cookie = encodeSignupIdentity(IDENTITY);
    const [, sig] = cookie.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...IDENTITY, email: "attacker@elsewhere.com" }),
      "utf8"
    ).toString("base64url");
    expect(decodeSignupIdentity(`${forged}.${sig}`)).toBeNull();
  });

  it("signs the hosted-domain claim too", () => {
    // `hd` is the strongest signal the org-email gate has. A client able to
    // set it could hand itself a Workspace verdict for any domain.
    const cookie = encodeSignupIdentity({ ...IDENTITY, hd: null });
    const [, sig] = cookie.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...IDENTITY, hd: "d901.org" }),
      "utf8"
    ).toString("base64url");
    expect(decodeSignupIdentity(`${forged}.${sig}`)).toBeNull();
    // And a consumer account's null survives the round trip as null.
    expect(decodeSignupIdentity(cookie)?.hd).toBeNull();
  });

  it("rejects a cookie signed with a different secret", () => {
    const cookie = encodeSignupIdentity(IDENTITY);
    process.env.AUTH_SECRET = "a-different-secret";
    expect(decodeSignupIdentity(cookie)).toBeNull();
  });

  it("rejects an expired cookie", () => {
    const stale = encodeSignupIdentity({ ...IDENTITY, exp: Math.floor(Date.now() / 1000) - 1 });
    expect(decodeSignupIdentity(stale)).toBeNull();
  });

  it("rejects junk without throwing", () => {
    for (const junk of [undefined, null, "", "no-dot", ".", "a.b", "....."]) {
      expect(decodeSignupIdentity(junk)).toBeNull();
    }
  });

  it("refuses to sign without AUTH_SECRET", () => {
    delete process.env.AUTH_SECRET;
    expect(() => encodeSignupIdentity(IDENTITY)).toThrow(/AUTH_SECRET/);
    // Decode fails closed rather than propagating the throw to a route.
    expect(decodeSignupIdentity("abc.def")).toBeNull();
  });
});
