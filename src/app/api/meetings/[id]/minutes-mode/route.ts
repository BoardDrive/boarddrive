import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, itemMinutes, sectionMinutes } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { getMinutesSeedFromAgenda } from "@/lib/settings";
import { getBoardRoster, resolveVotesLastMemberId } from "@/lib/board-roster";
import { buildStarAssignments } from "@/lib/motion-star";

// GET /api/meetings/[id]/minutes-mode
//
// Everything MinutesModePanel needs to open, in one response.
//
// It used to open by firing three requests — item-minutes, section-minutes and
// motion-stars — and waiting on all of them. They are always fetched together,
// by that one component, behind identical gates, so the split bought nothing
// and cost three times the per-request overhead: three auth checks, three
// capability gates, three `getTenantDb()` calls and three round trips, for
// what measured as ~95ms of actual SQL. On a district's wifi that overhead IS
// the load time.
//
// The collection routes those three replaced still exist and are NOT
// deprecated: /item-minutes and /section-minutes are what the paper minutes
// editor reads (minutes-review/use-minutes-data.ts), and every PUT still goes
// to its own /item-minutes/[itemId] or /section-minutes/[sectionId]. Only the
// read-side fan-out for this one panel is consolidated here.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const { id } = await params;

  // Concurrent, not sequential: these four touch different tables and none
  // depends on another's result. The meeting graph doubles as the existence
  // check the two minutes routes each used to spend a separate round trip on
  // — it has to be read for the ★ rotation anyway, and it is null for an id
  // that does not resolve.
  const [meeting, itemRows, sectionRows, members] = await Promise.all([
    db.query.meetings.findFirst({
      where: eq(meetings.id, id),
      columns: { id: true, motionsInNotes: true },
      with: {
        sections: {
          columns: { id: true, motion: true },
          orderBy: [asc(sections.sortOrder)],
          with: {
            items: {
              columns: { id: true, recommendedAction: true, recommendedActionType: true },
              orderBy: [asc(agendaItems.sortOrder)],
            },
          },
        },
      },
    }),
    db.query.itemMinutes.findMany({ where: eq(itemMinutes.meetingId, id) }),
    db.query.sectionMinutes.findMany({ where: eq(sectionMinutes.meetingId, id) }),
    getBoardRoster(db),
  ]);

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Depends on `members`, so it cannot join the batch above.
  const tenantId = await getTenantId();
  const votesLastMemberId = await resolveVotesLastMemberId(members, tenantId);
  const seedFromAgenda = await getMinutesSeedFromAgenda(tenantId).catch(() => false);
  const assignments = buildStarAssignments(
    meeting.id,
    meeting.sections,
    members,
    votesLastMemberId
  );

  return NextResponse.json({
    itemMinutes: itemRows,
    sectionMinutes: sectionRows,
    members,
    votesLastMemberId,
    assignments,
    seedFromAgenda,
    motionsInNotes: meeting.motionsInNotes,
  });
}
