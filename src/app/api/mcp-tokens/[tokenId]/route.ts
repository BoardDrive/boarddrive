import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { mcpTokens } from "@/lib/db/schema";
import { MCP_CONNECTOR_ROLES } from "@/lib/permissions";
import type { Role } from "@/lib/types";

/**
 * DELETE — remove one of the caller's own assistant connections. Its access
 * token stops working on the assistant's next tool call (tokens are resolved
 * live, not cached) and its refresh token can no longer be exchanged.
 *
 * Not gated on the platform setting: a person must be able to remove a
 * connection whether or not the connector is currently switched on.
 */
const ROLES: Role[] = [...MCP_CONNECTOR_ROLES];

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ tokenId: string }> }
) {
  const result = await requireRole(...ROLES);
  if ("response" in result) return result.response;
  const { tokenId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(tokenId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const db = await getTenantDb();
  const [row] = await db
    .update(mcpTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(mcpTokens.id, tokenId),
        eq(mcpTokens.userId, result.user.id),
        isNull(mcpTokens.revokedAt)
      )
    )
    .returning({ id: mcpTokens.id });
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ status: "revoked", id: row.id });
}
