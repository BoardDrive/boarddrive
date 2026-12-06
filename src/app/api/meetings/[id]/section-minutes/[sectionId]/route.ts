import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, sectionMinutes } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireMinutesEditable } from "@/lib/minutes/frozen";
import { buildMinutesMotionUpdates, resolveVotedAt } from "@/lib/minutes-motion";
import { getTenantSetting } from "@/lib/settings";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";
import { getTenantId } from "@/lib/tenant";

// PUT /api/meetings/[id]/section-minutes/[sectionId] — upsert per-section minutes
// (notes + motion/vote tracking for the section's recommended action)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const { user } = result;

  const { id, sectionId } = await params;

  // Every check before the write is independent, so they run as one round
  // (this route takes every autosave of the minutes editor). The answers are
  // still given in the same order: frozen, then meeting, then section.
  const [frozen, meeting, section, existing, tenantId] = await Promise.all([
    // Exported to Google: the record lives there now. A tab opened before that
    // still has a live editor whose autosave would write here — see frozen.ts.
    requireMinutesEditable(db, id),
    db.query.meetings.findFirst({
      where: eq(meetings.id, id),
      // `date` gates the auto-stamp — see resolveVotedAt.
      columns: { id: true, date: true },
    }),
    // Verify the section belongs to this meeting (prevents cross-meeting writes)
    db
      .select({ id: sections.id })
      .from(sections)
      .where(and(eq(sections.id, sectionId), eq(sections.meetingId, id)))
      .limit(1),
    db.query.sectionMinutes.findFirst({
      where: eq(sectionMinutes.sectionId, sectionId),
    }),
    getTenantId(),
  ]);
  if (frozen) return frozen;
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }
  if (section.length === 0) {
    return NextResponse.json({ error: "Section not found in this meeting" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));

  const built = buildMinutesMotionUpdates(body);
  if ("error" in built) {
    return NextResponse.json({ error: built.error }, { status: 400 });
  }
  const updates = built;

  // The district's own zone decides which calendar day the meeting ran on.
  const timeZone = resolveTimeZone(
    tenantId ? await getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId).catch(() => null) : null
  );

  const updateExisting = async (existing: typeof sectionMinutes.$inferSelect) => {
    // Only a change to who acted or how they voted moves `votedAt`; a save
    // carrying just notes or motionText returns undefined and leaves it.
    const votedAt = resolveVotedAt(existing, updates, { meetingDate: meeting.date, timeZone });
    const [updated] = await db
      .update(sectionMinutes)
      .set({
        ...updates,
        ...(votedAt !== undefined ? { votedAt } : {}),
        updatedBy: user.id,
        updatedAt: new Date(),
      })
      .where(eq(sectionMinutes.id, existing.id))
      .returning();
    return NextResponse.json({ data: updated });
  };

  if (existing) return updateExisting(existing);

  const [created] = await db
    .insert(sectionMinutes)
    .values({
      meetingId: id,
      sectionId,
      notes: updates.notes ?? "",
      motionByUserId: updates.motionByUserId ?? null,
      secondedByUserId: updates.secondedByUserId ?? null,
      motionText: updates.motionText ?? "",
      votes: updates.votes ?? {},
      motionResult: updates.motionResult ?? null,
      votedAt: resolveVotedAt({ votedAt: null }, updates, { meetingDate: meeting.date, timeZone }) ?? null,
      updatedBy: user.id,
    })
    // section_id is unique: a concurrent first save that loses the insert
    // updates the row the winner created instead of answering 500.
    .onConflictDoNothing({ target: sectionMinutes.sectionId })
    .returning();
  if (!created) {
    const winner = await db.query.sectionMinutes.findFirst({
      where: eq(sectionMinutes.sectionId, sectionId),
    });
    if (!winner) {
      console.error(`[/api/meetings/[id]/section-minutes] section ${sectionId}: insert lost a conflict but no existing row was found`);
      return NextResponse.json({ error: "Could not save minutes" }, { status: 500 });
    }
    return updateExisting(winner);
  }
  return NextResponse.json({ data: created }, { status: 201 });
}
