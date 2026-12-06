import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, attachments } from "@/lib/db/schema";
import { eq, inArray } from "drizzle-orm";
import { getAuthUser, requireRole } from "@/lib/api-auth";
import { getMeetingById, meetingAccessDenied } from "@/lib/db/queries";
import { meetingFolderName, renameFile, deleteFile } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { requireUnfrozenFields } from "@/lib/publish-freeze";
import { invalidMeetingFields } from "@/lib/meeting-validation";

// GET /api/meetings/[id]
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const user = await getAuthUser();
  const db = await getTenantDb();

  // Lightweight lookup: `?fields=date` returns just { id, date } so callers that
  // only need the meeting date (e.g. the nav sidebar's active-meeting bucketing)
  // don't pull the full sections → items → attachments graph (~48 KB → ~30 B).
  if (request.nextUrl.searchParams.get("fields") === "date") {
    const metaResult = await findMeeting(db, id, { id: true, date: true, status: true, time: true });
    if ("response" in metaResult) return metaResult.response;
    const meta = metaResult.meeting;
    // Full gate, matching the main branch's getMeetingById: the status-only
    // meetingHiddenFromViewer this branch previously used ignored the district
    // hideFromPublic switch and the publish-delay embargo, leaking { id, date }
    // of a hidden/embargoed published meeting to anonymous callers.
    if (await meetingAccessDenied(meta, user)) {
      return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }
    return NextResponse.json({ data: { id: meta.id, date: meta.date } });
  }

  // Delegate to the canonical query instead of re-deriving the visibility
  // rules here. getMeetingById applies the status gate, the publish-delay
  // embargo, private section/item filtering, the STAFF own-items rule, and
  // the AI-content rule (which correctly covers READER and STAFF-on-published,
  // where this route previously only stripped AI for anonymous callers).
  //
  // It also returns the curated `Meeting` shape rather than the raw row. The
  // hand-rolled version spread the Drizzle row straight into the response,
  // so anonymous callers received podcastScript, driveFolderId,
  // boardPacketDriveId, publicPacketDriveId, summaryPdfDriveId and every
  // other meeting column.
  const meeting = await getMeetingById(id, user);

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  return NextResponse.json({ data: meeting });
}

// PUT /api/meetings/[id] (ADMIN only)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { title, type, date, time, location, status, aiSummaryVisibleToBoard, podcastAudioVisibleToBoard, phoneBriefingVisibleToBoard, motionsInNotes } = body;

  // Validate the whole body before anything else runs. The Drive/attachment
  // renames below happen BEFORE the meeting row is updated, so a body that the
  // database rejects at the last step used to leave every attachment renamed to
  // a date and title the meeting never took.
  const invalid = invalidMeetingFields({ title, type, date, time, location });
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  for (const [field, value] of [
    ["aiSummaryVisibleToBoard", aiSummaryVisibleToBoard],
    ["podcastAudioVisibleToBoard", podcastAudioVisibleToBoard],
    ["phoneBriefingVisibleToBoard", phoneBriefingVisibleToBoard],
    ["motionsInNotes", motionsInNotes],
  ] as const) {
    if (value !== undefined && typeof value !== "boolean") {
      return NextResponse.json({ error: `${field} must be a boolean` }, { status: 400 });
    }
  }

  // Status is a transition, not a field. Writing it here set the column and
  // nothing else: `PUBLISHED` this way left publishedAt null, the Drive folder
  // still prefixed "Draft - ", no agenda PDF in Drive and no summary workflow —
  // a meeting that reads as posted public notice and was never posted. Each
  // transition owns those side effects, so each has its own route.
  if (status !== undefined) {
    return NextResponse.json(
      {
        error:
          "Status is changed through its own route: POST /publish, /unpublish, /move-to-draft or /move-to-review.",
      },
      { status: 400 }
    );
  }

  // Step 1: Fetch current meeting to detect date/title changes
  const current = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: {
      id: true,
      date: true,
      title: true,
      status: true,
      driveFolderId: true,
      podcastAudioDriveId: true,
      // Not otherwise needed here — selected so the publish-freeze guard can
      // tell a re-sent notice field from a changed one.
      time: true,
      location: true,
      type: true,
    },
  });

  if (!current) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // `status` is deliberately not a notice field: amending a posted agenda is
  // unpublish → edit → republish, and the freeze must not stand in the way of
  // that first step. The step itself is POST /unpublish, which is rejected
  // above if it arrives here as a field.
  const frozen = requireUnfrozenFields(current.status, "meeting", body, current);
  if (frozen) return frozen;

  // Can't make audio visible to the board before it's actually been generated.
  if (podcastAudioVisibleToBoard === true && !current.podcastAudioDriveId) {
    return NextResponse.json(
      { error: "Generate the podcast audio before making it visible to the board" },
      { status: 400 }
    );
  }

  const newDate = date !== undefined ? date : current.date;
  const newTitle = title !== undefined ? title : current.title;
  const oldDate = current.date;
  const oldTitle = current.title;

  // Step 2: Detect if date or title actually changed
  const dateChanged = newDate !== oldDate;
  const titleChanged = newTitle !== oldTitle;
  const needsDriveRename = dateChanged || titleChanged;

  if (needsDriveRename) {
    const oldPrefix = `${oldDate} ${oldTitle}`;
    // Folder keeps its "Draft - " prefix while DRAFT so renames don't strip it
    // mid-editing (publish is what removes the prefix).
    const newFolderName = meetingFolderName(current.status, newDate, newTitle);

    // Step 3: Collect attachments that have a driveFileId and the old prefix in their fileName
    const meetingSections = await db.query.sections.findMany({
      where: eq(sections.meetingId, id),
      columns: { id: true },
    });

    let meetingAttachments: { id: string; fileName: string; driveFileId: string | null }[] = [];
    if (meetingSections.length > 0) {
      const sectionIds = meetingSections.map((s) => s.id);
      const meetingItems = await db.query.agendaItems.findMany({
        where: inArray(agendaItems.sectionId, sectionIds),
        columns: { id: true },
      });

      if (meetingItems.length > 0) {
        const itemIds = meetingItems.map((i) => i.id);
        meetingAttachments = await db.query.attachments.findMany({
          where: inArray(attachments.agendaItemId, itemIds),
          columns: { id: true, fileName: true, driveFileId: true },
        });
      }
    }

    // Rename stored files whose display name still carries the old meeting
    // prefix. Drive objects are renamed in Drive; hosted objects keep their
    // key and only the DB fileName changes.
    const attachmentsToRename = meetingAttachments.filter(
      (a) => a.fileName.includes(oldPrefix)
    );

    // Resolved once for both the folder and every attachment renamed below —
    // they all belong to the same district's Drive.
    const renameTenantId = await getTenantId();
    const renameCred = renameTenantId ? await credentialForTenant(renameTenantId) : PLATFORM_DRIVE;

    // Step 4: Rename the Drive folder (non-fatal)
    if (current.driveFolderId) {
      try {
        await renameFile(renameCred, current.driveFolderId, newFolderName);
      } catch (err) {
        console.error(`[PUT /api/meetings/${id}] Failed to rename drive folder:`, err);
      }
    }

    // Step 6: Rename each attachment file on Drive in parallel (non-fatal)
    if (attachmentsToRename.length > 0) {
      await Promise.allSettled(
        attachmentsToRename.map(async (a) => {
          const newFileName = a.fileName.replace(oldPrefix, `${newDate} ${newTitle}`);
          if (a.driveFileId) {
            try {
              await renameFile(renameCred, a.driveFileId, newFileName);
            } catch (err) {
              console.error(
                `[PUT /api/meetings/${id}] Failed to rename Drive file ${a.driveFileId}:`,
                err
              );
            }
          }
        })
      );

      // Step 7: Update fileName in DB for each attachment (regardless of Drive rename result).
      // Use allSettled — if one update fails we still want to attempt the rest,
      // otherwise an early rejection leaves the DB out of sync with the Drive
      // files we just renamed above.
      const dbResults = await Promise.allSettled(
        attachmentsToRename.map((a) => {
          const newFileName = a.fileName.replace(oldPrefix, `${newDate} ${newTitle}`);
          return db
            .update(attachments)
            .set({ fileName: newFileName, updatedAt: new Date() })
            .where(eq(attachments.id, a.id));
        })
      );
      dbResults.forEach((r, i) => {
        if (r.status === "rejected") {
          console.error(
            `[PUT /api/meetings/${id}] Failed to update fileName for attachment ${attachmentsToRename[i].id}:`,
            r.reason
          );
        }
      });
    }
  }

  // Step 8: Update the meeting record
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (title !== undefined) updates.title = title;
  if (type !== undefined) updates.type = type;
  if (date !== undefined) updates.date = date;
  if (time !== undefined) updates.time = time;
  if (location !== undefined) updates.location = location;
  if (status !== undefined) updates.status = status;
  if (aiSummaryVisibleToBoard !== undefined) updates.aiSummaryVisibleToBoard = aiSummaryVisibleToBoard;
  if (podcastAudioVisibleToBoard !== undefined) updates.podcastAudioVisibleToBoard = podcastAudioVisibleToBoard;
  if (phoneBriefingVisibleToBoard !== undefined) updates.phoneBriefingVisibleToBoard = phoneBriefingVisibleToBoard;
  if (motionsInNotes !== undefined) updates.motionsInNotes = motionsInNotes;

  const [updated] = await db
    .update(meetings)
    .set(updates)
    .where(eq(meetings.id, id))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  return NextResponse.json({ data: updated });
}

// DELETE /api/meetings/[id] (ADMIN only)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;

  const [deleted] = await db
    .delete(meetings)
    .where(eq(meetings.id, id))
    .returning();

  if (!deleted) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  if (deleted.driveFolderId) {
    try {
      const tenantId = await getTenantId();
      const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      await deleteFile(cred, deleted.driveFolderId);
    } catch (err) {
      console.error("[meeting-delete] Failed to delete Drive folder (non-fatal):", err);
    }
  }

  return NextResponse.json({ data: deleted });
}
