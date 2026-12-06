import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections, itemStatusEnum } from "@/lib/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { requireAuth, getAuthUser } from "@/lib/api-auth";
import { canCreateItem, canViewItem, canViewPrivateSection, filterSectionsForUser } from "@/lib/permissions";
import { meetingAccessDenied, mapAgendaItem, hideAiForViewer } from "@/lib/db/queries";
import { RECOMMENDED_ACTION_TYPES } from "@/lib/types";
import { requireUnfrozenStructure } from "@/lib/publish-freeze";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { splitTitle } from "@/lib/agenda-titles";
import { renumberSectionItems, SORT_ORDER_APPEND } from "@/lib/db/agenda-renumber";

// GET /api/meetings/[id]/sections/[sectionId]/items
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const { id, sectionId } = await params;
  const user = await getAuthUser();
  const db = await getTenantDb();

  // Verify meeting belongs to tenant
  const meetingResult = await findMeeting(db, id, { id: true, status: true, date: true, time: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;
  // Hide DRAFT/REVIEW meeting contents from callers who can't view them —
  // without this gate the UUID alone would expose unpublished items. Also
  // applies the district privacy switch and the publish-delay embargo, which
  // this route bypassed.
  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const sectionCheck = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!sectionCheck) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  if (sectionCheck.isPrivate && !canViewPrivateSection(user)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const allRows = await db.query.agendaItems.findMany({
    where: eq(agendaItems.sectionId, sectionId),
    orderBy: [asc(agendaItems.sortOrder)],
    with: {
      attachments: {
        orderBy: [asc(attachments.sortOrder)],
      },
    },
  });

  // STAFF on non-PUBLISHED meetings sees only their own items — the same
  // creator rule mapSection applies, so this route and the agenda viewer agree.
  const rows = allRows.filter((r) =>
    canViewItem(user, { createdBy: r.createdBy }, meeting.status)
  );

  // The same two steps the canonical read (mapMeeting) runs, in the same order:
  // filterSectionsForUser blanks a PRIVATE item's prose, AI and attachments for
  // callers who may not see private content, then mapAgendaItem applies the
  // attachment allowlist to whatever survived.
  //
  // Step two used to be a hand-rolled blocklist that deleted aiSummary and
  // description but kept `htmlContent` — the whole body of a board-only HTML
  // paste — and every PRIVATE attachment row hanging off a PUBLIC item, which
  // filterSectionsForUser passes through untouched. Raw paste content is served
  // only by /api/attachments/[id]/render, which gates it board-only.
  const [visible] = filterSectionsForUser(
    [{ isPrivate: sectionCheck.isPrivate, items: rows }],
    user
  );
  const hideAi = hideAiForViewer(user, meeting.status);
  const data = visible.items.map((i) =>
    mapAgendaItem(i, {
      sectionIsPrivate: sectionCheck.isPrivate,
      meetingStatus: meeting.status,
      user,
      hideAi,
    })
  );

  return NextResponse.json({ data });
}

// POST /api/meetings/[id]/sections/[sectionId]/items (ADMIN or STAFF for non-private sections)
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;
  const meetingCheck = meetingCheckResult.meeting;

  const frozen = requireUnfrozenStructure(meetingCheck.status);
  if (frozen) return frozen;

  // Check if section is private — verify section belongs to this meeting
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  if (!canCreateItem(result.user, section.isPrivate)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { title, description, recommendedAction, recommendedActionType, sortOrder, status, isPrivate, aiSummary } = body;

  if (!title || sortOrder === undefined) {
    return NextResponse.json(
      { error: "Missing required fields: title, sortOrder" },
      { status: 400 }
    );
  }

  if (
    recommendedActionType !== undefined &&
    !(RECOMMENDED_ACTION_TYPES as readonly string[]).includes(recommendedActionType)
  ) {
    return NextResponse.json({ error: "Invalid recommendedActionType" }, { status: 400 });
  }

  // Unchecked, a value outside the enum reached Postgres and the route
  // answered a bare 500. Same rule as the PUT handler.
  if (status !== undefined && status !== null && !(itemStatusEnum.enumValues as readonly string[]).includes(status)) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400 });
  }

  // The board-only note (surfaced as "Private note" in the item editor).
  // PUT has always accepted it; POST did not, so an item could only get one on
  // a second round trip. Same validation as the PUT handler.
  if (aiSummary !== undefined && aiSummary !== null && typeof aiSummary !== "string") {
    return NextResponse.json({ error: "Invalid aiSummary" }, { status: 400 });
  }

  // Only users who can view private content may mark an item private — otherwise
  // a STAFF user could hide their own items from the public agenda while still
  // being unable to see them themselves.
  if (isPrivate === true && !canViewPrivateSection(result.user)) {
    return NextResponse.json(
      { error: "Insufficient permissions to mark item as private" },
      { status: 403 }
    );
  }

  // Neither the letter nor the position is taken from the caller — this route
  // still requires `title`/`sortOrder` in the body for backward compatibility,
  // but only the name half of the title survives, and the placeholder
  // sortOrder just secures "goes to the end" until the renumber pass below
  // replaces both with a value derived from the item's actual position.
  const item = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(agendaItems)
      .values({
        sectionId,
        title: splitTitle(title).name,
        description: sanitizeRichTextForStorage(description || ""),
        recommendedAction: recommendedAction || "",
        ...(recommendedActionType !== undefined ? { recommendedActionType } : {}),
        sortOrder: SORT_ORDER_APPEND,
        status: status || "DRAFT",
        // A private section's items are always private — the PUT handler
        // refuses to make one public, so accepting `false` here created an
        // item that every later save was refused for. Otherwise inherit the
        // section's privacy when the caller doesn't specify one.
        isPrivate:
          section.isPrivate
            ? true
            : typeof isPrivate === "boolean"
              ? isPrivate
              : section.isPrivate,
        ...(typeof aiSummary === "string" && aiSummary.trim()
          ? { aiSummary: sanitizeRichTextForStorage(aiSummary), aiSummaryAt: new Date() }
          : {}),
        createdBy: result.user.id,
      })
      .returning();

    const rows = await renumberSectionItems(tx, sectionId);
    const row = rows.find((r) => r.id === inserted.id);
    return row ? { ...inserted, sortOrder: row.sortOrder, title: row.title } : inserted;
  });

  return NextResponse.json({ data: { ...item, attachments: [] } }, { status: 201 });
}
