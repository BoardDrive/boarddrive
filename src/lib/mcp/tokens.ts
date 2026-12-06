/**
 * The secrets behind an MCP connector connection (src/lib/mcp/oauth.ts issues
 * them): access tokens, refresh tokens and one-time authorization codes.
 *
 * Format: `<prefix><tenantId as 32 hex>_<43 chars of base64url>` — 256 random
 * bits, prefixed with the district so a secret can be resolved without a
 * fleet-wide index (each district's rows live in its own database). The
 * tenant id is a routing hint, not a credential: the secret's hash must also
 * be found in THAT district's tables, so a secret edited to name another
 * district simply does not resolve.
 *
 * The prefix says what a secret is for, so a refresh token presented as an
 * access token (or a code as either) fails at the parse, before any lookup.
 *
 * Resolution is live, deliberately unlike `resolveAuth()`'s membership cache:
 * a removed connection, a removed user or a demotion below the connector
 * audience takes effect on the next tool call.
 */
import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { mcpTokens, users } from "@/lib/db/schema";
import { getTenantById } from "@/lib/tenant";
import { canUseMcpConnector } from "@/lib/permissions";
import type { Plan } from "@/lib/tenant";
import type { Role } from "@/lib/types";

const MCP_SECRET_PREFIX = {
  access: "bdmcp_",
  refresh: "bdmcpr_",
  code: "bdmcpc_",
} as const;
type McpSecretKind = keyof typeof MCP_SECRET_PREFIX;

const BODY_RE = /^([0-9a-f]{32})_([A-Za-z0-9_-]{43})$/;

/** How often a token's lastUsedAt is rewritten; a busy chat makes many calls. */
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

interface NewSecret {
  /** Handed to the client once. Never stored. */
  value: string;
  hash: string;
  hint: string;
}

export function mintMcpSecret(kind: McpSecretKind, tenantId: string): NewSecret {
  const compactTenant = tenantId.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(compactTenant)) throw new Error("tenantId is not a UUID");
  const secret = crypto.randomBytes(32).toString("base64url");
  const value = `${MCP_SECRET_PREFIX[kind]}${compactTenant}_${secret}`;
  return { value, hash: hashMcpSecret(value), hint: secret.slice(0, 6) };
}

export function hashMcpSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** The district a well-formed secret of this kind names, or null. Says nothing about validity. */
export function parseMcpSecret(kind: McpSecretKind, value: unknown): { tenantId: string } | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const prefix = MCP_SECRET_PREFIX[kind];
  if (!trimmed.startsWith(prefix)) return null;
  const m = BODY_RE.exec(trimmed.slice(prefix.length));
  if (!m) return null;
  const h = m[1];
  return {
    tenantId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`,
  };
}

export interface McpCaller {
  tenantId: string;
  tenantSlug: string;
  plan: Plan;
  tokenId: string;
  user: { id: string; email: string; name: string; role: Role };
}

/**
 * The person an access token acts for, or null for anything that should be
 * refused: malformed, unknown, expired, removed, a suspended district, a
 * deleted user, or a user no longer in the connector audience.
 */
export async function resolveMcpToken(raw: unknown): Promise<McpCaller | null> {
  const parsed = parseMcpSecret("access", raw);
  if (!parsed) return null;
  const token = (raw as string).trim();

  const tenant = await getTenantById(parsed.tenantId).catch(() => null);
  if (!tenant || tenant.status === "SUSPENDED") return null;

  const db = await getTenantDb(tenant.id);
  const now = new Date();
  const row = await db.query.mcpTokens.findFirst({
    where: and(
      eq(mcpTokens.tokenHash, hashMcpSecret(token)),
      isNull(mcpTokens.revokedAt),
      gt(mcpTokens.expiresAt, now)
    ),
  });
  if (!row) return null;

  const user = await db.query.users.findFirst({
    where: eq(users.id, row.userId),
    columns: { id: true, email: true, name: true, role: true },
  });
  if (!user || !user.role || !canUseMcpConnector(user.role)) return null;

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
    // Bookkeeping only; a failed write must not fail the call.
    await db
      .update(mcpTokens)
      .set({ lastUsedAt: now })
      .where(eq(mcpTokens.id, row.id))
      .catch((err) => console.error("[mcp] lastUsedAt update failed:", err));
  }

  return {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    plan: tenant.plan,
    tokenId: row.id,
    user: { id: user.id, email: user.email, name: user.name, role: user.role as Role },
  };
}
