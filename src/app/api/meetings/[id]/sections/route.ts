import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sections } from "@/lib/db/schema";
import { getAuthUser, requireRole } from "@/lib/api-auth";
import { getMeetingById } from "@/lib/db/queries";
import { requireUnfrozenStructure } from "@/lib/publish-freeze";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { splitTitle } from "@/lib/agenda-titles";
import { renumberMeetingSections, SORT_ORDER_APPEND } from "@/lib/db/agenda-renumber";

// GET /api/meetings/[id]/sections
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const user = await getAuthUser();

  // Delegate to the canonical read. It applies the full visibility gate
  // (meetingAccessDenied layers the DRAFT/REVIEW status check with the district
  // hideFromPublic switch and the publish-delay embargo) AND projects every row
  // through mapSection.
  //
  // This route used to return raw Drizzle rows through filterSectionsForUser +
  // filterItemsForUser, which only blank PRIVATE items and drop items the
  // caller may not see. On a PUBLIC item they pass the row through untouched —
  // so a READER got each item's board-only aiSummary and createdBy, plus every
  // private attachment row hanging off it, htmlContent (the whole body of a
  // board-only HTML paste) included. mapSection filters attachments per item
  // and never emits htmlContent at all.
  const meeting = await getMeetingById(id, user);
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  return NextResponse.json({ data: meeting.sections });
}

// POST /api/meetings/[id]/sections (ADMIN only)
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;
  const meetingCheck = meetingCheckResult.meeting;

  const frozen = requireUnfrozenStructure(meetingCheck.status);
  if (frozen) return frozen;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { title, sortOrder, isPrivate, description, motion, motionIsReady, descriptionIsPrivate } = body;

  if (!title || sortOrder === undefined) {
    return NextResponse.json(
      { error: "Missing required fields: title, sortOrder" },
      { status: 400 }
    );
  }

  // The number is never taken from the caller — this route still requires
  // `title`/`sortOrder` in the body for backward compatibility, but only the
  // name half of the title survives, and the placeholder sortOrder just
  // secures "goes to the end" until the renumber pass replaces both with a
  // value derived from actual position. Callers that need a specific
  // position (e.g. inserting mid-agenda) follow this with a reorder call,
  // which is authoritative over where it ends up.
  const section = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(sections)
      .values({
        meetingId: id,
        title: splitTitle(title).name,
        sortOrder: SORT_ORDER_APPEND,
        description: sanitizeRichTextForStorage(description ?? ""),
        motion: sanitizeRichTextForStorage(motion ?? ""),
        motionIsReady: motionIsReady ?? false,
        descriptionIsPrivate: descriptionIsPrivate ?? false,
        isPrivate: isPrivate ?? false,
      })
      .returning();

    const rows = await renumberMeetingSections(tx, id);
    const row = rows.find((r) => r.id === inserted.id);
    return row ? { ...inserted, sortOrder: row.sortOrder, title: row.title } : inserted;
  });

  return NextResponse.json({ data: { ...section, items: [] } }, { status: 201 });
}
