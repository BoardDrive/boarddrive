import { NextRequest, NextResponse, after } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { meetingFolderName, renameFile } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";

// POST /api/meetings/[id]/unpublish (ADMIN only)
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { status: true, driveFolderId: true, date: true, title: true },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  if (meeting.status !== "PUBLISHED") {
    return NextResponse.json(
      { error: "Only published meetings can be unpublished" },
      { status: 400 }
    );
  }

  if (meeting.driveFolderId) {
    // Renamed after the response, as publish does: the folder name is
    // cosmetic and non-fatal, and the person unpublishing should not wait on a
    // Google call for it. The credential is resolved now, while the request's
    // tenant context is still in hand.
    const folderId = meeting.driveFolderId;
    try {
      const tenantId = await getTenantId();
      const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      after(async () => {
        try {
          await renameFile(cred, folderId, meetingFolderName("DRAFT", meeting.date, meeting.title));
        } catch (err) {
          console.error("[/api/meetings/[id]/unpublish] Drive folder rename failed (non-fatal):", err);
        }
      });
    } catch (err) {
      console.error("[/api/meetings/[id]/unpublish] Drive folder rename failed (non-fatal):", err);
    }
  }

  const [updated] = await db
    .update(meetings)
    // Clearing publishedAt is what makes re-publishing start a fresh window:
    // the agenda stopped being visible, so "since published" restarts when it
    // becomes visible again.
    .set({ status: "DRAFT", publishedAt: null, updatedAt: new Date() })
    .where(eq(meetings.id, id))
    .returning();

  return NextResponse.json({ data: updated });
}
