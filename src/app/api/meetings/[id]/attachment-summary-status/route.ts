import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { canEditItem } from "@/lib/permissions";

// Attachments uploaded within this window without a summary are treated as still-processing.
// Older nulls (non-extractable files, failed runs, AI disabled) will never get a summary.
// Kept in sync with the per-item sibling route.
const RECENT_UPLOAD_WINDOW_MS = 90_000;

// GET /api/meetings/[id]/attachment-summary-status
// Meeting-wide version of the per-item route under
// sections/[sectionId]/items/[itemId]/attachment-summary-status. The AI Summary
// Maker needs the pending state of every item at once to decide which rows to
// warn on — one call instead of one per item.
//
// Deliberately does NOT use meetingWithRelations(): the response is keyed by
// item id, so it has no ordering dependency, and narrowing the columns keeps
// this cheap enough to re-poll while attachment workflows finish.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const { id: meetingId } = await params;
  const db = await getTenantDb();

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true },
    with: {
      sections: {
        columns: { id: true },
        with: {
          items: {
            columns: { id: true, createdBy: true },
            with: {
              attachments: {
                columns: { id: true, aiSummary: true, createdAt: true },
              },
            },
          },
        },
      },
    },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const now = Date.now();
  const items = meeting.sections
    .flatMap((s) => s.items)
    // Items the caller can't edit are omitted rather than 403'ing the whole
    // meeting — a STAFF user simply gets status for their own items.
    .filter((i) => canEditItem(result.user, i.createdBy))
    .map((i) => ({
      itemId: i.id,
      total: i.attachments.length,
      pending: i.attachments.filter(
        (a) =>
          !a.aiSummary &&
          !!a.createdAt &&
          now - a.createdAt.getTime() < RECENT_UPLOAD_WINDOW_MS
      ).length,
    }));

  return NextResponse.json({ items });
}
