import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { createMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { cloneItemValues, cloneSectionValues } from "@/lib/meeting-clone";

// POST /api/meetings/[id]/clone (SUPERUSER only)
//
// Clones the agenda structure of a past meeting — sections + items (titles,
// descriptions, recommended actions) — into a new DRAFT meeting. File
// attachments are NOT copied. Instead, a plain-text "Prior attachments"
// breadcrumb is appended to each item's description listing the non-private
// attachments from the source item (private ones are skipped since filenames
// can be sensitive).
//
// The new meeting's title/type/date/time/location come from the POST body; the
// source supplies only the agenda skeleton.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id: sourceId } = await params;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { title, type, date, time, location } = body;

  if (!title || !date || !time || !location) {
    return NextResponse.json(
      { error: "Missing required fields: title, date, time, location" },
      { status: 400 }
    );
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: "Invalid date format. Expected YYYY-MM-DD" },
      { status: 400 }
    );
  }

  const validTypes = ["REGULAR", "SPECIAL", "COMMITTEE", "COMMITTEE_OF_THE_WHOLE", "NOTICE_OF_QUORUM"];
  if (type && !validTypes.includes(type)) {
    return NextResponse.json(
      { error: `Invalid meeting type. Expected one of: ${validTypes.join(", ")}` },
      { status: 400 }
    );
  }

  const source = await db.query.meetings.findFirst({
    where: eq(meetings.id, sourceId),
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            orderBy: [asc(agendaItems.sortOrder)],
            with: { attachments: true },
          },
        },
      },
    },
  });

  if (!source) {
    return NextResponse.json({ error: "Source meeting not found" }, { status: 404 });
  }

  const [newMeeting] = await db
    .insert(meetings)
    .values({
      title,
      type: type || "REGULAR",
      date,
      time,
      location,
      status: "DRAFT",
      // The next meeting of the same committee is a committee meeting too.
      motionsInNotes: source.motionsInNotes,
    })
    .returning();

  if (source.sections.length > 0) {
    const newSectionRows = await db
      .insert(sections)
      .values(source.sections.map((s) => cloneSectionValues(newMeeting.id, s)))
      .returning({ id: sections.id, sortOrder: sections.sortOrder });

    // Map by sortOrder (unique within a meeting by convention) so we don't
    // rely on RETURNING row ordering matching input ordering.
    const newSectionIdBySortOrder = new Map(
      newSectionRows.map((r) => [r.sortOrder, r.id])
    );

    const itemRows: (typeof agendaItems.$inferInsert)[] = [];
    for (const srcSection of source.sections) {
      const newSectionId = newSectionIdBySortOrder.get(srcSection.sortOrder);
      if (!newSectionId) continue;
      for (const srcItem of srcSection.items) {
        itemRows.push(cloneItemValues(newSectionId, srcItem, srcItem.attachments, result.user.id));
      }
    }

    if (itemRows.length > 0) {
      await db.insert(agendaItems).values(itemRows);
    }
  }

  try {
    const tenantId = await getTenantId();
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    await createMeetingDraftFolder(cred, newMeeting.id, newMeeting.date, newMeeting.title);
  } catch (err) {
    console.error("[/api/meetings/[id]/clone] Drive folder creation failed (non-fatal):", err);
  }

  return NextResponse.json({ data: { ...newMeeting, sections: [] } }, { status: 201 });
}
