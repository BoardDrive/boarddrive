import { NextResponse } from "next/server";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantSlug } from "@/lib/tenant";
import { mcpTokens } from "@/lib/db/schema";
import { MCP_CONNECTOR_ROLES } from "@/lib/permissions";
import { getMcpConfig } from "@/lib/mcp/config";
import { mcpResourceUrl } from "@/lib/mcp/oauth";
import type { Role } from "@/lib/types";

/**
 * GET — what the "Connect AI assistant" dialog shows: this district's MCP
 * server URL (the one thing a person pastes into their chat assistant) and
 * their own live connections, each removable via DELETE /api/mcp-tokens/[id].
 *
 * Connections are created only by the OAuth consent screen
 * (src/lib/mcp/oauth.ts); there is no way to mint a token by hand.
 */
const ROLES: Role[] = [...MCP_CONNECTOR_ROLES];

export async function GET() {
  const result = await requireRole(...ROLES);
  if ("response" in result) return result.response;
  const config = await getMcpConfig();
  if (!config) return NextResponse.json({ error: "The AI assistant connector is not enabled" }, { status: 404 });
  const slug = await getTenantSlug();
  if (!slug) return NextResponse.json({ error: "No district" }, { status: 400 });

  const db = await getTenantDb();
  const connections = await db.query.mcpTokens.findMany({
    where: and(
      eq(mcpTokens.userId, result.user.id),
      isNull(mcpTokens.revokedAt),
      gt(mcpTokens.refreshExpiresAt, new Date())
    ),
    orderBy: [desc(mcpTokens.createdAt)],
    columns: { id: true, name: true, createdAt: true, lastUsedAt: true },
  });
  return NextResponse.json(
    { serverUrl: mcpResourceUrl(config.url, slug), connections },
    { headers: { "Cache-Control": "no-store" } }
  );
}
