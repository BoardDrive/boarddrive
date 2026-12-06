/**
 * The capability a phone briefing call carries through Twilio and the voice
 * bridge.
 *
 * Neither Twilio's webhooks nor the bridge have a user session, and neither
 * reaches the app through the proxy, so there is no signed tenant context for
 * them to lean on. The token is what stands in for both: it names one
 * `phoneCalls` row in one tenant, it is HMAC'd with a key derived from
 * AUTH_SECRET, and it expires. Everything the bridge may do — read the session
 * config, run a briefing tool — is scoped to the call the token names, and
 * every read re-derives the meeting and caller from that row rather than
 * trusting anything else in the request.
 *
 * The key is derived, not AUTH_SECRET itself, so a token can never be replayed
 * as some other AUTH_SECRET-keyed MAC (tenant headers, session cookies).
 */
import crypto from "node:crypto";

/** Long enough to ring, connect and run a full 20-minute call, with slack. */
export const CALL_TOKEN_TTL_SECONDS = 60 * 60;

interface CallTokenClaims {
  callId: string;
  tenantId: string;
  /** Unix seconds. */
  exp: number;
}

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is required to sign phone call tokens");
  return crypto.createHmac("sha256", secret).update("voice-call-token:v1").digest();
}

function mac(body: string): string {
  return crypto.createHmac("sha256", key()).update(body).digest("base64url");
}

export function signCallToken(
  claims: Omit<CallTokenClaims, "exp">,
  now: number = Date.now()
): string {
  const full: CallTokenClaims = {
    ...claims,
    exp: Math.floor(now / 1000) + CALL_TOKEN_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(full)).toString("base64url");
  return `${body}.${mac(body)}`;
}

/** The claims, or null for anything malformed, forged, or expired. */
export function verifyCallToken(
  token: string | null | undefined,
  now: number = Date.now()
): CallTokenClaims | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;

  const expected = mac(body);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object") return null;
  const { callId, tenantId, exp } = claims as Record<string, unknown>;
  if (typeof callId !== "string" || typeof tenantId !== "string" || typeof exp !== "number") {
    return null;
  }
  if (exp * 1000 <= now) return null;
  return { callId, tenantId, exp };
}
