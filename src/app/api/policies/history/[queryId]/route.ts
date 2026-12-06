/**
 * GET    /api/policies/history/[queryId] — reopen a saved question with its
 *                                          stored answer and citations.
 * DELETE /api/policies/history/[queryId] — remove it from the rail.
 *
 * Both are scoped to the caller's own rows, so one user can't read or delete
 * another's saved questions by id.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { policyQueries } from "@/lib/db/schema";
import { requirePolicyReader } from "@/lib/policies/guard";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ queryId: string }> }
) {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;
  const { queryId } = await params;

  const item = await db.query.policyQueries.findFirst({
    where: and(eq(policyQueries.id, queryId), eq(policyQueries.userId, user.id)),
  });
  if (!item) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ item });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ queryId: string }> }
) {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;
  const { queryId } = await params;

  const [deleted] = await db
    .delete(policyQueries)
    .where(and(eq(policyQueries.id, queryId), eq(policyQueries.userId, user.id)))
    .returning({ id: policyQueries.id });

  if (!deleted) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json({ status: "deleted" });
}
