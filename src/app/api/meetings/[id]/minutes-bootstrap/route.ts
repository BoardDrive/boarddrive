/**
 * GET /api/meetings/[id]/minutes-bootstrap
 *
 * Priority payload for Draft Minutes first paint: the board roster plus the
 * item/section minutes rows for the first two card-deck entities (first
 * public section, then its first public item — same order the Cards editor
 * walks). The remaining minutes and the full AI notes blob load in the
 * background via the existing endpoints.
 */
import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  sections,
  agendaItems,
  itemMinutes,
  sectionMinutes,
} from "@/lib/db/schema";
import { getBoardRoster, meetingStarAssignments, resolveVotesLastMemberId } from "@/lib/board-roster";
import { getTenantId } from "@/lib/tenant";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** First two deck keys in Cards agenda order (public sections/items only). */
async function firstTwoDeckEntities(
  db: Awaited<ReturnType<typeof getTenantDb>>,
  meetingId: string
): Promise<{ sectionIds: string[]; itemIds: string[]; primedKeys: string[] }> {
  const sectionRows = await db.query.sections.findMany({
    where: and(eq(sections.meetingId, meetingId), eq(sections.isPrivate, false)),
    orderBy: [asc(sections.sortOrder)],
    columns: { id: true },
  });

  const sectionIds: string[] = [];
  const itemIds: string[] = [];
  const primedKeys: string[] = [];

  for (const section of sectionRows) {
    if (primedKeys.length >= 2) break;
    sectionIds.push(section.id);
    primedKeys.push(`section:${section.id}`);
    if (primedKeys.length >= 2) break;

    const items = await db.query.agendaItems.findMany({
      where: and(eq(agendaItems.sectionId, section.id), eq(agendaItems.isPrivate, false)),
      orderBy: [asc(agendaItems.sortOrder)],
      columns: { id: true },
      limit: 2 - primedKeys.length,
    });
    for (const item of items) {
      itemIds.push(item.id);
      primedKeys.push(`item:${item.id}`);
      if (primedKeys.length >= 2) break;
    }
  }

  return { sectionIds, itemIds, primedKeys };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  }

  const db = await getTenantDb();
  const meetingResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  const [{ sectionIds, itemIds, primedKeys }, members] = await Promise.all([
    firstTwoDeckEntities(db, id),
    getBoardRoster(db),
  ]);

  const votesLastMemberId = await resolveVotesLastMemberId(members, await getTenantId());
  const [assignments, itemRows, sectionRows] = await Promise.all([
    meetingStarAssignments(db, id, members, votesLastMemberId),
    itemIds.length > 0
      ? db.query.itemMinutes.findMany({
          where: and(eq(itemMinutes.meetingId, id), inArray(itemMinutes.agendaItemId, itemIds)),
        })
      : Promise.resolve([]),
    sectionIds.length > 0
      ? db.query.sectionMinutes.findMany({
          where: and(
            eq(sectionMinutes.meetingId, id),
            inArray(sectionMinutes.sectionId, sectionIds)
          ),
        })
      : Promise.resolve([]),
  ]);

  return NextResponse.json({
    primedKeys,
    itemMinutes: itemRows,
    sectionMinutes: sectionRows,
    members,
    votesLastMemberId,
    assignments,
  });
}
