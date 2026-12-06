import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, itemMinutes } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireMinutesEditable } from "@/lib/minutes/frozen";
import { buildMinutesMotionUpdates, resolveVotedAt } from "@/lib/minutes-motion";
import { getTenantSetting } from "@/lib/settings";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";
import { getTenantId } from "@/lib/tenant";

// PUT /api/meetings/[id]/item-minutes/[itemId] — upsert per-item minutes
// (body may also carry `skipped`: leave this item out of the minutes)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const { user } = result;

  const { id, itemId } = await params;

  // Every check before the write is independent, so they run as one round
  // (this route takes every autosave of the minutes editor). The answers are
  // still given in the same order: frozen, then meeting, then item.
  const [frozen, meeting, item, existing, tenantId] = await Promise.all([
    // Exported to Google: the record lives there now. A tab opened before that
    // still has a live editor whose autosave would write here — see frozen.ts.
    requireMinutesEditable(db, id),
    db.query.meetings.findFirst({
      where: eq(meetings.id, id),
      // `date` gates the auto-stamp — see resolveVotedAt.
      columns: { id: true, date: true },
    }),
    // Verify the agenda item belongs to this meeting (prevents cross-meeting writes)
    db
      .select({ id: agendaItems.id })
      .from(agendaItems)
      .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
      .where(and(eq(agendaItems.id, itemId), eq(sections.meetingId, id)))
      .limit(1),
    db.query.itemMinutes.findFirst({
      where: eq(itemMinutes.agendaItemId, itemId),
    }),
    getTenantId(),
  ]);
  if (frozen) return frozen;
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }
  if (item.length === 0) {
    return NextResponse.json({ error: "Agenda item not found in this meeting" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));

  const built = buildMinutesMotionUpdates(body);
  if ("error" in built) {
    return NextResponse.json({ error: built.error }, { status: 400 });
  }
  const updates = built;

  // Not part of the shared motion builder: sections have no such flag, and the
  // builder's output is spread straight into an update.
  let skipped: boolean | undefined;
  if (body.skipped !== undefined) {
    if (typeof body.skipped !== "boolean") {
      return NextResponse.json({ error: "skipped must be a boolean" }, { status: 400 });
    }
    skipped = body.skipped;
  }

  // The district's own zone decides which calendar day the meeting ran on.
  const timeZone = resolveTimeZone(
    tenantId ? await getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId).catch(() => null) : null
  );

  const updateExisting = async (existing: typeof itemMinutes.$inferSelect) => {
    // Only a change to who acted or how they voted moves `votedAt`; a save
    // carrying just notes or motionText returns undefined and leaves it.
    const votedAt = resolveVotedAt(existing, updates, { meetingDate: meeting.date, timeZone });
    const [updated] = await db
      .update(itemMinutes)
      .set({
        ...updates,
        ...(skipped !== undefined ? { skipped } : {}),
        ...(votedAt !== undefined ? { votedAt } : {}),
        updatedBy: user.id,
        updatedAt: new Date(),
      })
      .where(eq(itemMinutes.id, existing.id))
      .returning();
    return NextResponse.json({ data: updated });
  };

  if (existing) return updateExisting(existing);

  const [created] = await db
    .insert(itemMinutes)
    .values({
      meetingId: id,
      agendaItemId: itemId,
      notes: updates.notes ?? "",
      motionByUserId: updates.motionByUserId ?? null,
      secondedByUserId: updates.secondedByUserId ?? null,
      motionText: updates.motionText ?? "",
      votes: updates.votes ?? {},
      motionResult: updates.motionResult ?? null,
      skipped: skipped ?? false,
      votedAt: resolveVotedAt({ votedAt: null }, updates, { meetingDate: meeting.date, timeZone }) ?? null,
      updatedBy: user.id,
    })
    // agenda_item_id is unique. Two first saves for the same item (typing,
    // then moving on before the first returns) both find no row; the loser
    // of the insert used to hit the unique index and answer 500.
    .onConflictDoNothing({ target: itemMinutes.agendaItemId })
    .returning();
  if (!created) {
    const winner = await db.query.itemMinutes.findFirst({
      where: eq(itemMinutes.agendaItemId, itemId),
    });
    if (!winner) {
      console.error(`[/api/meetings/[id]/item-minutes] item ${itemId}: insert lost a conflict but no existing row was found`);
      return NextResponse.json({ error: "Could not save minutes" }, { status: 500 });
    }
    return updateExisting(winner);
  }
  return NextResponse.json({ data: created }, { status: 201 });
}
