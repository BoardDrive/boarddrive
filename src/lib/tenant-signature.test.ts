import { beforeAll, describe, expect, it } from "vitest";
import { signTenantContext, verifyTenantSignature } from "./tenant-signature";

/**
 * The rule these encode: the proxy is the only component allowed to assert
 * tenant context, and the signature is how the RSC/route runtime tells the
 * proxy's headers from a caller's. It covers the plan and the slug as well as
 * the id, which is what lets getTenantContext() trust the headers as they
 * stand instead of re-reading the registry to re-derive them — so a caller who
 * somehow obtained a valid signature for one triple must not be able to reuse
 * it while swapping in a richer plan.
 */

const CTX = { id: "11111111-2222-3333-4444-555555555555", plan: "DEFAULT", slug: "lhs" };

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-for-tenant-signature";
});

describe("signTenantContext / verifyTenantSignature", () => {
  it("verifies the exact triple it signed", () => {
    expect(verifyTenantSignature(CTX, signTenantContext(CTX))).toBe(true);
  });

  it("rejects a missing or malformed signature", () => {
    expect(verifyTenantSignature(CTX, null)).toBe(false);
    expect(verifyTenantSignature(CTX, undefined)).toBe(false);
    expect(verifyTenantSignature(CTX, "")).toBe(false);
    expect(verifyTenantSignature(CTX, "deadbeef")).toBe(false);
  });

  it("rejects a signature lifted onto another tenant's id", () => {
    const sig = signTenantContext(CTX);
    expect(
      verifyTenantSignature({ ...CTX, id: "99999999-2222-3333-4444-555555555555" }, sig)
    ).toBe(false);
  });

  it("rejects a plan upgrade — the whole point of signing the plan", () => {
    const sig = signTenantContext(CTX);
    expect(verifyTenantSignature({ ...CTX, plan: "PRO" }, sig)).toBe(false);
  });

  it("rejects a swapped slug", () => {
    const sig = signTenantContext(CTX);
    expect(verifyTenantSignature({ ...CTX, slug: "other" }, sig)).toBe(false);
  });

  it("does not let field boundaries be shifted between id, plan and slug", () => {
    // Without length prefixes, ("a", "bc", "d") and ("ab", "c", "d") would
    // concatenate to the same payload and share a signature.
    const a = signTenantContext({ id: "a", plan: "bc", slug: "d" });
    const b = signTenantContext({ id: "ab", plan: "c", slug: "d" });
    expect(a).not.toBe(b);
  });

  it("is keyed by AUTH_SECRET", () => {
    const sig = signTenantContext(CTX);
    process.env.AUTH_SECRET = "a-different-secret";
    expect(verifyTenantSignature(CTX, sig)).toBe(false);
    process.env.AUTH_SECRET = "test-secret-for-tenant-signature";
    expect(verifyTenantSignature(CTX, sig)).toBe(true);
  });

  it("refuses to operate without AUTH_SECRET rather than trusting anything", () => {
    const saved = process.env.AUTH_SECRET;
    delete process.env.AUTH_SECRET;
    expect(() => signTenantContext(CTX)).toThrow(/AUTH_SECRET/);
    expect(() => verifyTenantSignature(CTX, "deadbeef")).toThrow(/AUTH_SECRET/);
    process.env.AUTH_SECRET = saved;
  });
});
