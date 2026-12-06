/**
 * GET /api/policies/history — the caller's saved policy questions, newest
 * first, for the left rail. Scoped to the caller's own rows: a question is a
 * record of what one person was looking into, not shared tenant content.
 */
import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { policyQueries } from "@/lib/db/schema";
import { requirePolicyReader } from "@/lib/policies/guard";

const MAX_ITEMS = 50;

export async function GET() {
  const result = await requirePolicyReader();
  if ("response" in result) return result.response;
  const { db, user } = result.ctx;

  const items = await db
    .select({
      id: policyQueries.id,
      title: policyQueries.title,
      // The rail shows the question itself over three lines, not the 60-char
      // derived title. Returning both means rows saved before that change still
      // render something sensible via the title fallback.
      question: policyQueries.question,
      createdAt: policyQueries.createdAt,
    })
    .from(policyQueries)
    .where(eq(policyQueries.userId, user.id))
    .orderBy(desc(policyQueries.createdAt))
    .limit(MAX_ITEMS);

  return NextResponse.json({ items });
}
