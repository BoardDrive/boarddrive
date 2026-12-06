import crypto from "node:crypto";

// The proxy (src/proxy.ts) is the only component allowed to assert tenant
// context. It injects `x-tenant-id` AFTER resolving the tenant from the URL
// slug + verifying membership. But the proxy's matcher excludes static-asset
// paths, so a request to e.g. `/logo.svg` bypasses the proxy entirely — and
// without a signature, a client-supplied `x-tenant-id` header on such a path
// would be trusted verbatim by getTenantContext(), a cross-tenant read.
//
// To close that gap regardless of matcher coverage, the proxy stamps an HMAC
// over the tenant id, plan and slug, keyed by AUTH_SECRET. getTenantContext()
// trusts those headers only when the signature verifies, so a header set that
// did not transit the proxy (and therefore carries no valid signature) is
// ignored. AUTH_SECRET is available in both the proxy and the route/RSC
// runtime (both Node), and an external client cannot compute the HMAC without
// it.

export const TENANT_SIGNATURE_HEADER = "x-tenant-sig";

/** The tenant facts the proxy asserts, and the signature therefore covers. */
export interface SignedTenantContext {
  id: string;
  plan: string;
  slug: string;
}

function payload(ctx: SignedTenantContext): string {
  // Length-prefix each field so no combination of values can be re-parsed as a
  // different triple (a slug containing the separator, say).
  return [ctx.id, ctx.plan, ctx.slug]
    .map((part) => `${part.length}:${part}`)
    .join("|");
}

function getSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    // Fail closed: without the secret we cannot prove proxy origin, so refuse
    // to operate rather than silently trusting unsigned headers.
    throw new Error(
      "AUTH_SECRET is required to sign/verify tenant context headers"
    );
  }
  return secret;
}

/**
 * HMAC-SHA256 of the tenant id, plan and slug, keyed by AUTH_SECRET. Hex-encoded.
 *
 * The plan and slug are inside the MAC, not just the id, so the receiving side
 * can trust the whole `x-tenant-*` triple the proxy set. It used to sign the id
 * alone, which meant `getTenantContext()` had to re-read the registry on every
 * render purely to re-derive the plan — a control-DB round trip in front of the
 * root layout, on a value the proxy had just looked up in the same request.
 * Covering all three removes that read and authenticates two more fields.
 */
export function signTenantContext(ctx: SignedTenantContext): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(`tenant-ctx:${payload(ctx)}`)
    .digest("hex");
}

/** Constant-time verification that `signature` was produced by signTenantContext(ctx). */
export function verifyTenantSignature(
  ctx: SignedTenantContext,
  signature: string | null | undefined
): boolean {
  if (!signature) return false;
  const expected = signTenantContext(ctx);
  // timingSafeEqual throws on length mismatch; pre-check keeps it constant-time
  // for equal-length inputs while rejecting wrong-length ones cheaply.
  if (signature.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expected)
    );
  } catch {
    return false;
  }
}
