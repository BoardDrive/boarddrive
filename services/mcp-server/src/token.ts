import crypto from "node:crypto";

/** Same shape the app mints (src/lib/mcp/tokens.ts). Checked here only to refuse junk early. */
const TOKEN_RE = /^bdmcp_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/;

/** The person's token from `Authorization: Bearer …`, or null. */
export function bearerToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(value.trim());
  if (!m || !TOKEN_RE.test(m[1])) return null;
  return m[1];
}

/** A key for in-memory bookkeeping that is not the token itself. */
export function tokenKey(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 32);
}
