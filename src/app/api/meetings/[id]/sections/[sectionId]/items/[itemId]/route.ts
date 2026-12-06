import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, agendaItems, attachments, sections, users, itemMinutes, itemStatusEnum } from "@/lib/db/schema";
import { removeAttachmentFiles } from "@/lib/attachments/remove-files";
import { getTenantId } from "@/lib/tenant";
import { eq, asc, and } from "drizzle-orm";
import { requireAuth, getAuthUser } from "@/lib/api-auth";
import { canEditItem, canDeleteItem, canAdvanceItemStatus, canCreateItem, canViewItem, canViewPrivateSection, filterSectionsForUser } from "@/lib/permissions";
import { meetingAccessDenied, mapAgendaItem, hideAiForViewer } from "@/lib/db/queries";
import { RECOMMENDED_ACTION_TYPES } from "@/lib/types";
import { renamedTitle } from "@/lib/agenda-titles";
import { renumberSectionItems, SORT_ORDER_APPEND } from "@/lib/db/agenda-renumber";
import { requireUnfrozenFields, requireUnfrozenStructure } from "@/lib/publish-freeze";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";

// GET /api/meetings/[id]/sections/[sectionId]/items/[itemId]
export async function GET(
  _request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const { id, sectionId, itemId } = await params;
  const user = await getAuthUser();
  const db = await getTenantDb();

  // Verify meeting belongs to tenant
  const meetingResult = await findMeeting(db, id, { id: true, status: true, date: true, time: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;
  // Hide DRAFT/REVIEW item content from callers who can't view the meeting,
  // and apply the district privacy switch and publish-delay embargo that this
  // route bypassed.
  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Verify the section belongs to this tenant-validated meeting — prevents
  // using a (sectionId, itemId) pair from another tenant's meeting while
  // holding a legit meetingId from the caller's own tenant.
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  if (section.isPrivate && !canViewPrivateSection(user)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    with: {
      attachments: {
        orderBy: [asc(attachments.sortOrder)],
      },
    },
  });

  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // STAFF on non-PUBLISHED meetings can only see their own items.
  if (!canViewItem(user, { createdBy: item.createdBy }, meeting.status)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The same two steps the canonical read (mapMeeting) runs, in the same order:
  // filterSectionsForUser blanks a PRIVATE item's prose, AI and attachments for
  // callers who may not see private content, then mapAgendaItem applies the
  // attachment allowlist to whatever survived.
  //
  // Step two used to be a hand-rolled blocklist that deleted aiSummary and
  // description but kept `htmlContent` — the whole body of a board-only HTML
  // paste — and every PRIVATE attachment row on a PUBLIC item, which
  // filterSectionsForUser passes through untouched. Raw paste content is served
  // only by /api/attachments/[id]/render, which gates it board-only.
  const [visible] = filterSectionsForUser(
    [{ isPrivate: section.isPrivate, items: [item] }],
    user
  );
  const data = mapAgendaItem(visible.items[0], {
    sectionIsPrivate: section.isPrivate,
    meetingStatus: meeting.status,
    user,
    hideAi: hideAiForViewer(user, meeting.status),
  });

  return NextResponse.json({ data });
}

// PUT /api/meetings/[id]/sections/[sectionId]/items/[itemId]
export async function PUT(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { itemId, id: meetingId, sectionId } = await params;

  // Resolve the item and everything this handler needs to know about what it
  // hangs off in ONE round trip.
  //
  // This was three, awaited in sequence — meeting, then section, then item —
  // and it is the hottest write path in the product: the item editor autosaves
  // a second after the typist pauses, so every pause in a long edit paid three
  // serial round trips on a pool capped at three connections per tenant, before
  // the UPDATE itself.
  //
  // The joins carry the same chain the separate queries asserted: the item sits
  // in this section, and the section sits in this meeting. A row comes back
  // only if the whole chain holds, so nothing is loosened by collapsing them.
  // The three distinct 404 messages collapse into one, which is no loss —
  // "Item not found" is what the caller can act on, and not saying which link
  // of the chain broke stops the handler confirming that some other tenant-
  // adjacent id exists.
  const [scope] = await db
    .select({
      meetingId: meetings.id,
      meetingStatus: meetings.status,
      sectionIsPrivate: sections.isPrivate,
      item: agendaItems,
    })
    .from(agendaItems)
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .innerJoin(meetings, eq(sections.meetingId, meetings.id))
    .where(
      and(
        eq(agendaItems.id, itemId),
        eq(agendaItems.sectionId, sectionId),
        eq(sections.meetingId, meetingId)
      )
    )
    .limit(1);

  if (!scope) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // Named as before so the rest of this handler reads unchanged.
  const meetingCheck = { id: scope.meetingId, status: scope.meetingStatus };
  const sectionCheck = { isPrivate: scope.sectionIsPrivate };
  const existing = scope.item;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  // sortOrder is intentionally not read from the body — position is decided
  // by the renumber pass below, never by a client-supplied number.
  const { title, description, recommendedAction, recommendedActionType, status, isPrivate, sectionId: targetSectionId, aiSummary, itemSummary, createdBy } = body;

  const frozen = requireUnfrozenFields(meetingCheck.status, "item", body, existing);
  if (frozen) return frozen;

  // Validate status enum
  if (status !== undefined && !(itemStatusEnum.enumValues as readonly string[]).includes(status)) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400 });
  }

  if (
    recommendedActionType !== undefined &&
    !(RECOMMENDED_ACTION_TYPES as readonly string[]).includes(recommendedActionType)
  ) {
    return NextResponse.json({ error: "Invalid recommendedActionType" }, { status: 400 });
  }

  // Validate string field lengths
  if (title !== undefined && (typeof title !== "string" || title.length > 500)) {
    return NextResponse.json({ error: "Invalid title" }, { status: 400 });
  }
  if (description !== undefined && typeof description !== "string") {
    return NextResponse.json({ error: "Invalid description" }, { status: 400 });
  }
  if (aiSummary !== undefined && aiSummary !== null && typeof aiSummary !== "string") {
    return NextResponse.json({ error: "Invalid aiSummary" }, { status: 400 });
  }
  if (itemSummary !== undefined && itemSummary !== null && typeof itemSummary !== "string") {
    return NextResponse.json({ error: "Invalid itemSummary" }, { status: 400 });
  }

  // Check status change permissions separately
  if (status !== undefined && status !== existing.status) {
    if (!canAdvanceItemStatus(result.user, existing.createdBy, existing.status, status)) {
      return NextResponse.json({ error: "Cannot change item status" }, { status: 403 });
    }
  }

  // Check general edit permissions
  if (!canEditItem(result.user, existing.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  // Only users who can view private content may toggle isPrivate — without this
  // a STAFF user editing their own item could mark it private and hide it from
  // the public agenda even though they can't see private items themselves.
  if (isPrivate === true && existing.isPrivate !== true && !canViewPrivateSection(result.user)) {
    return NextResponse.json(
      { error: "Insufficient permissions to mark item as private" },
      { status: 403 }
    );
  }

  // Items inside a private section cannot be toggled to public — the section
  // privacy cascades down to its items. Note: this checks the SOURCE section.
  // Moving an item out of a private section AND making it public in the same
  // request is intentionally rejected; the UI flow is two-step (move first,
  // then toggle public from the new section).
  if (isPrivate === false && sectionCheck.isPrivate) {
    return NextResponse.json(
      { error: "Cannot make item public while its section is private" },
      { status: 403 }
    );
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };

  if (createdBy !== undefined && createdBy !== existing.createdBy) {
    const role = result.user.role;
    const isAdminOrAbove = role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN";
    if (!isAdminOrAbove) {
      return NextResponse.json(
        { error: "Insufficient permissions to reassign owner" },
        { status: 403 }
      );
    }
    if (typeof createdBy !== "string" || createdBy.length === 0) {
      return NextResponse.json({ error: "Invalid createdBy" }, { status: 400 });
    }
    const member = await db.query.users.findFirst({
      where: eq(users.id, createdBy),
      columns: { id: true },
    });
    if (!member) {
      return NextResponse.json(
        { error: "User is not a member of this tenant" },
        { status: 400 }
      );
    }
    updates.createdBy = createdBy;
  }
  // The ordinal letter is never taken from the caller — renumberSectionItems
  // below re-derives it from the item's actual position after this write, so
  // only the name half of an incoming title is kept here. Position itself
  // (sortOrder) is decided the same way: a plain edit leaves it where it is,
  // a move sends it to the end of the target section — never a client-sent
  // number.
  // The editors resend the title on every autosave; only a real rename is
  // written, so a description edit does not trigger the renumber pass below.
  const newTitle = renamedTitle(title, existing.title);
  if (newTitle !== undefined) updates.title = newTitle;
  if (description !== undefined) updates.description = sanitizeRichTextForStorage(description);
  if (recommendedAction !== undefined) updates.recommendedAction = recommendedAction;
  if (recommendedActionType !== undefined) updates.recommendedActionType = recommendedActionType;
  if (status !== undefined) updates.status = status;
  if (typeof isPrivate === "boolean") updates.isPrivate = isPrivate;
  if (aiSummary !== undefined) updates.aiSummary = sanitizeRichTextForStorage(aiSummary);
  // itemSummaryAt is deliberately left alone, same as aiSummaryAt above: it
  // records when the AI last generated, and a hand edit in Summary Maker is
  // not a generation.
  if (itemSummary !== undefined) updates.itemSummary = sanitizeRichTextForStorage(itemSummary);

  // Handle move (cross-section, optionally cross-meeting)
  let isCrossMeetingMove = false;
  if (targetSectionId !== undefined && targetSectionId !== existing.sectionId) {
    // Moves out of a frozen agenda are not allowed.
    if (meetingCheck.status === "PUBLISHED" || meetingCheck.status === "ARCHIVED") {
      return NextResponse.json(
        { error: "Cannot move items out of a published or archived meeting" },
        { status: 403 }
      );
    }
    const targetSection = await db.query.sections.findFirst({
      where: eq(sections.id, targetSectionId),
      columns: { id: true, isPrivate: true },
      with: {
        meeting: { columns: { id: true, status: true } },
      },
    });
    if (!targetSection) {
      return NextResponse.json({ error: "Target section not found" }, { status: 404 });
    }
    // Destination meeting must be editable (DRAFT or REVIEW only).
    if (targetSection.meeting.status !== "DRAFT" && targetSection.meeting.status !== "REVIEW") {
      return NextResponse.json(
        { error: "Target meeting must be DRAFT or REVIEW" },
        { status: 400 }
      );
    }
    // Verify user has permission to create items in the target section
    if (!canCreateItem(result.user, targetSection.isPrivate)) {
      return NextResponse.json({ error: "Cannot move item to this section" }, { status: 403 });
    }
    updates.sectionId = targetSectionId;
    // A placeholder guaranteed to sort after every existing row in the target
    // section — renumberSectionItems below immediately replaces it with a
    // clean dense value, this just secures "goes to the end" in the meantime.
    updates.sortOrder = SORT_ORDER_APPEND;
    // Cascade privacy on move into a private section so DB state matches the
    // visual cascade (the editor would lock the item as private anyway).
    if (targetSection.isPrivate) {
      updates.isPrivate = true;
    }
    isCrossMeetingMove = targetSection.meeting.id !== meetingCheck.id;
  }

  const sourceSectionId = existing.sectionId;
  const isCrossSectionMove = targetSectionId !== undefined && targetSectionId !== sourceSectionId;

  const whereItem = and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sourceSectionId));

  // A content edit (the autosave case) leaves position and letters alone, so
  // it is one UPDATE with no transaction — on Neon a transaction needs a
  // WebSocket session, while a plain query goes over HTTP.
  const needsRenumber = isCrossSectionMove || newTitle !== undefined;

  // A rename or a move and its renumbering happen in one transaction: a crash
  // or a second request interleaved between the write and the renumber pass
  // cannot leave a section with a stale letter or a duplicated position.
  const finalItem = !needsRenumber
    ? (await db.update(agendaItems).set(updates).where(whereItem).returning())[0]
    : await db.transaction(async (tx) => {
        const [updated] = await tx.update(agendaItems).set(updates).where(whereItem).returning();
        if (isCrossSectionMove) await renumberSectionItems(tx, sourceSectionId);
        const rows = await renumberSectionItems(tx, isCrossSectionMove ? targetSectionId : sourceSectionId);
        const row = rows.find((r) => r.id === itemId);
        return row ? { ...updated, sortOrder: row.sortOrder, title: row.title } : updated;
      });

  // Item minutes are tied to a specific meeting's session; if the item is moved
  // to a different meeting, the prior minutes shouldn't follow.
  if (isCrossMeetingMove) {
    await db.delete(itemMinutes).where(eq(itemMinutes.agendaItemId, itemId));
  }

  return NextResponse.json({ data: finalItem });
}

// DELETE /api/meetings/[id]/sections/[sectionId]/items/[itemId]
export async function DELETE(
  _request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId, itemId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheck2Result = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingCheck2Result) return meetingCheck2Result.response;
  const meetingCheck2 = meetingCheck2Result.meeting;

  const frozenDelete = requireUnfrozenStructure(meetingCheck2.status);
  if (frozenDelete) return frozenDelete;

  // Verify the section belongs to this tenant-validated meeting
  const sectionCheck = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true },
  });
  if (!sectionCheck) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const existing = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
  });
  if (!existing) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  if (!canDeleteItem(result.user, existing.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { deleted, removedFiles } = await db.transaction(async (tx) => {
    // Read inside the transaction: the delete takes these rows with it by
    // cascade, and their files are removed below once it has committed.
    const removedFiles = await tx
      .select({
        id: attachments.id,
        driveFileId: attachments.driveFileId,
        storageKey: attachments.storageKey,
        storageProvider: attachments.storageProvider,
      })
      .from(attachments)
      .where(eq(attachments.agendaItemId, itemId));
    const [row] = await tx
      .delete(agendaItems)
      .where(and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)))
      .returning();
    // Close the gap the deletion left — otherwise "A, C, D" stays "A, C, D"
    // instead of relettering to "A, B, C" until someone happens to reorder.
    await renumberSectionItems(tx, sectionId);
    return { deleted: row, removedFiles };
  });

  // The confirmation promises the attachments are removed; the cascade only
  // removed their rows. Non-fatal and scope-checked — see removeAttachmentFiles.
  await removeAttachmentFiles(removedFiles, await getTenantId(), `[/api/meetings/${id}/.../items/${itemId} DELETE]`);

  return NextResponse.json({ data: deleted });
}
