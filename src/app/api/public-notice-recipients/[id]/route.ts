import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { publicNoticeRecipients } from "@/lib/db/schema";

// DELETE /api/public-notice-recipients/[id] — take one address off the press
// list (SUPERUSER)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const { id } = await params;
  // A malformed id would reach Postgres as an invalid uuid and surface as a 500.
  if (!UUID.test(id)) {
    return NextResponse.json({ error: "Address not found" }, { status: 404 });
  }

  const db = await getTenantDb();
  const removed = await db
    .delete(publicNoticeRecipients)
    .where(eq(publicNoticeRecipients.id, id))
    .returning({ id: publicNoticeRecipients.id });
  if (removed.length === 0) {
    return NextResponse.json({ error: "Address not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
