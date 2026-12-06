import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { createMotionTrackingSheet } from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { getBoardRoster, resolveVotesLastMemberId } from "@/lib/board-roster";
import { requireFeature } from "@/lib/features-server";
import { freeExportDenial } from "@/lib/plan-limits";

// GET /api/meetings/[id]/motion-pdf
// Pro feature — generates a printable per-item motion table. Who votes last is
// read from the district's setting, never from the request: a caller-supplied
// override could disagree with what Minutes Mode shows for the same meeting.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  // Committee meetings don't have a fixed board roster to print or call roll
  // from, so the download offers a nameless variant — blank rows to hand-fill,
  // roll-call blocks skipped. Defaults to including names (today's behavior).
  const includeNames = new URL(request.url).searchParams.get("includeNames") !== "false";

  const gate = await requireFeature("showMotionTracking");
  if (gate) return gate;

  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            orderBy: [asc(agendaItems.sortOrder)],
          },
        },
      },
    },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const boardMembers = await getBoardRoster(db);

  const lastMemberId = await resolveVotesLastMemberId(boardMembers, await getTenantId());

  const pdfBytes = await createMotionTrackingSheet(
    {
      id: meeting.id,
      title: meeting.title,
      date: meeting.date,
      sections: meeting.sections.map((s) => ({
        id: s.id,
        title: s.title,
        motion: s.motion,
        items: s.items.map((i) => ({
          id: i.id,
          title: i.title,
          recommendedAction: i.recommendedAction,
          recommendedActionType: i.recommendedActionType,
        })),
      })),
    },
    boardMembers,
    lastMemberId,
    { includeNames }
  );

  const fileName = includeNames
    ? `${meeting.date}-Motion-Tracking.pdf`
    : `${meeting.date}-Motion-Tracking-Blank.pdf`;

  return new NextResponse(Buffer.from(pdfBytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
