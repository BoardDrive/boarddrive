import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, attachments } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { meetingAccessDenied } from "@/lib/db/queries";
import { isPdfMergeable } from "@/lib/storage/file-ref";
import { freeExportDenial } from "@/lib/plan-limits";

// GET /api/meetings/[id]/packet/options — return the section/item/attachment
// tree used by the board packet print-options modal so the user can choose
// layout and which attachments to include.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthUser();
  const userRole = user?.role ?? "PUBLIC";
  const canDownload =
    userRole === "PLATFORM_ADMIN" ||
    userRole === "SUPERUSER" ||
    userRole === "ADMIN" ||
    userRole === "BOARD_PRESIDENT" ||
    userRole === "BOARD_MEMBER";

  if (!canDownload) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            orderBy: [asc(agendaItems.sortOrder)],
            with: {
              attachments: {
                orderBy: [asc(attachments.sortOrder)],
              },
            },
          },
        },
      },
    },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Same status question the packet itself answers. This route listed the whole
  // agenda tree — every section, item and attachment file name — with no status
  // gate at all, so a board member could enumerate an unpublished agenda (and a
  // Review one they are outside the preview audience for) by meeting id. The
  // packet route added this check for exactly that reason; the options modal
  // that precedes it has to ask the same question or the gate is decorative.
  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const tree = meeting.sections.map((s) => ({
    id: s.id,
    title: s.title,
    isPrivate: s.isPrivate,
    items: s.items.map((i) => ({
      id: i.id,
      title: i.title,
      isPrivate: i.isPrivate,
      attachments: i.attachments
        .filter((a) => a.mimeType !== "text/html-snippet")
        .map((a) => ({
          id: a.id,
          fileName: a.fileName,
          fileSize: a.fileSize,
          isPrivate: a.isPrivate,
          mergeable: isPdfMergeable(a),
        })),
    })),
  }));

  return NextResponse.json({
    meeting: {
      id: meeting.id,
      title: meeting.title,
      date: meeting.date,
      time: meeting.time ?? "",
      location: meeting.location ?? "",
      type: meeting.type,
    },
    sections: tree,
  });
}
