import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { minutes } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { requireMeetingAccess, readJson, findMeeting } from "@/lib/api-helpers";
import { requireMinutesEditable } from "@/lib/minutes/frozen";
import { getReviewPreviewAudience, meetingHiddenFromViewer } from "@/lib/db/queries";
import { canViewUnapprovedMinutes } from "@/lib/permissions";

// GET /api/meetings/[id]/minutes
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth();
  if ("response" in authResult) return authResult.response;
  const db = await getTenantDb();

  const { id } = await params;

  // Verify meeting belongs to tenant and gate by status — without this any
  // authenticated member (incl. READER) could read a DRAFT meeting's minutes.
  const meetingResult = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;
  if (meetingHiddenFromViewer(meeting.status, authResult.user, await getReviewPreviewAudience())) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const record = await db.query.minutes.findFirst({
    where: eq(minutes.meetingId, id),
  });

  if (!record) {
    return NextResponse.json({ data: null });
  }

  // Unapproved minutes are working notes, not a public record: they can hold
  // closed-session detail that never survives into the approved version. The
  // status gate above only asks whether the MEETING is viewable, so without
  // this any authenticated member — READER included — could read the draft.
  // The sibling vote-tracking routes are SUPERUSER-only for the same reason.
  if (record.status !== "APPROVED" && !canViewUnapprovedMinutes(authResult.user)) {
    return NextResponse.json({ data: null });
  }

  return NextResponse.json({ data: record });
}

// POST /api/meetings/[id]/minutes - Create or update minutes
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const db = await getTenantDb();
  const { user } = access;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;

  if (body.content !== undefined && typeof body.content !== "string") {
    return NextResponse.json({ error: "content must be a string" }, { status: 400 });
  }
  if (typeof body.content === "string" && body.content.length > 2_000_000) {
    return NextResponse.json({ error: "content too large" }, { status: 400 });
  }

  // Upsert: create if not exists, update if exists
  const existing = await db.query.minutes.findFirst({
    where: eq(minutes.meetingId, id),
  });

  if (existing) {
    const [updated] = await db
      .update(minutes)
      .set({
        content: body.content,
        updatedAt: new Date(),
      })
      .where(eq(minutes.id, existing.id))
      .returning();

    return NextResponse.json({ data: updated });
  }

  const [created] = await db
    .insert(minutes)
    .values({
      meetingId: id,
      content: body.content || "",
      createdBy: user.id,
    })
    .returning();

  return NextResponse.json({ data: created }, { status: 201 });
}

// PUT /api/meetings/[id]/minutes - Update status (approve)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const db = await getTenantDb();

  // Frozen once the minutes have moved to Google — see frozen.ts.
  const frozen = await requireMinutesEditable(db, id);
  if (frozen) return frozen;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;

  if (body.content !== undefined && typeof body.content !== "string") {
    return NextResponse.json({ error: "content must be a string" }, { status: 400 });
  }
  if (typeof body.content === "string" && body.content.length > 2_000_000) {
    return NextResponse.json({ error: "content too large" }, { status: 400 });
  }

  const VALID_MINUTES_STATUSES = ["DRAFT", "APPROVED"];
  if (body.status !== undefined && !VALID_MINUTES_STATUSES.includes(body.status)) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400 });
  }

  const existing = await db.query.minutes.findFirst({
    where: eq(minutes.meetingId, id),
  });

  if (!existing) {
    return NextResponse.json({ error: "Minutes not found" }, { status: 404 });
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.content !== undefined) updates.content = body.content;
  if (body.status !== undefined) {
    updates.status = body.status;
    if (body.status === "APPROVED") {
      updates.approvedAt = new Date();
    }
  }

  const [updated] = await db
    .update(minutes)
    .set(updates)
    .where(eq(minutes.id, existing.id))
    .returning();

  return NextResponse.json({ data: updated });
}
