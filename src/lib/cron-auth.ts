import crypto from "node:crypto";

/**
 * Whether a request carries the Vercel cron `Authorization: Bearer <CRON_SECRET>`.
 *
 * Shared by every route under /api/cron so they cannot drift. The compare is
 * constant-time over fixed-width digests — a plain `===` returns at the first
 * mismatched character, which lets a caller recover the secret a byte at a
 * time from response timings — the same shape as `bridgeAuthorized`
 * (src/ee/voice/server.ts) and the MCP secret check (src/lib/mcp/config.ts).
 * No secret configured means no request is authorized.
 */
export function cronAuthorized(
  request: Request,
  secret: string | undefined = process.env.CRON_SECRET
): boolean {
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const presented = header.slice(7);
  if (!presented) return false;
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}
