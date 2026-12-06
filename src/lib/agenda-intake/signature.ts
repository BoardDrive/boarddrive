/**
 * Webhook signature verification for the inbound-email endpoint.
 *
 * This route is the one unauthenticated POST in the app that writes rows into
 * a district's database, so "did this actually come from our Email Worker"
 * has to be answered before anything else happens — including before the body
 * is parsed.
 *
 * Implements the Standard Webhooks scheme, which our own Email Worker signs with
 * (`services/email-intake/src/sign.ts`, whose tests run its output through this
 * file): HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, keyed by the
 * base64 secret after the `whsec_` prefix, compared against a space-delimited
 * list of `v1,<base64>` candidates. Written out rather than adding the `svix`
 * dependency — it is fifteen lines, and this file is easier to audit than a
 * transitive tree.
 *
 * Two properties matter and both are load-bearing:
 *   - the RAW body is signed, so the caller must verify before `JSON.parse`
 *     and must not re-serialize
 *   - the timestamp is checked, so a captured-and-replayed delivery stops
 *     working five minutes later
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** Standard Webhooks' recommended tolerance, in both directions. */
const TOLERANCE_MS = 5 * 60_000;

export type SignatureFailure =
  | "missing_secret"
  | "missing_headers"
  | "stale_timestamp"
  | "no_match";

export type SignatureResult = { ok: true } | { ok: false; reason: SignatureFailure };

/** Both header spellings: Svix's own, and the vendor-neutral Standard Webhooks one. */
function header(headers: Headers, svix: string, standard: string): string | null {
  return headers.get(svix) ?? headers.get(standard);
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  // timingSafeEqual throws on a length mismatch, which would itself leak
  // length. Compare fixed-width digests of the two instead.
  const digest = (buf: Buffer) => createHmac("sha256", "cmp").update(buf).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function verifyWebhookSignature(
  secret: string | null | undefined,
  headers: Headers,
  rawBody: string,
  nowMs: number = Date.now()
): SignatureResult {
  if (!secret) return { ok: false, reason: "missing_secret" };

  const id = header(headers, "svix-id", "webhook-id");
  const timestamp = header(headers, "svix-timestamp", "webhook-timestamp");
  const signatures = header(headers, "svix-signature", "webhook-signature");
  if (!id || !timestamp || !signatures) return { ok: false, reason: "missing_headers" };

  const sentMs = Number(timestamp) * 1000;
  if (!Number.isFinite(sentMs) || Math.abs(nowMs - sentMs) > TOLERANCE_MS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest("base64");

  // The header carries every currently-valid signature, which is what makes
  // secret rotation possible without dropping deliveries mid-flight.
  for (const candidate of signatures.split(" ")) {
    const [version, value] = candidate.split(",");
    if (version !== "v1" || !value) continue;
    if (constantTimeEquals(expected, value)) return { ok: true };
  }
  return { ok: false, reason: "no_match" };
}

/** Constant-time comparison of a district's address token. */
export function tokensMatch(expected: string | null | undefined, received: string): boolean {
  if (!expected) return false;
  return constantTimeEquals(expected, received);
}
