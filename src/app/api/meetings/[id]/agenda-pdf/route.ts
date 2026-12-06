import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { getDistrictName, meetingAccessDenied, meetingWithRelations } from "@/lib/db/queries";
import { createBasicPublicAgenda } from "@/lib/pdf/toc-generator";
import { agendaPdfFileName, buildAgendaModel } from "@/lib/pdf/agenda-model";
import { createBasicBoardAgenda } from "@/ee";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { getTenantId } from "@/lib/tenant";
import { freeExportDenial } from "@/lib/plan-limits";

// GET /api/meetings/[id]/agenda-pdf?version=board
// Pro: board version with descriptions and private sections.
// Default: public version with titles only.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  const db = await getTenantDb();
  // The caller, the agenda, the district name and the logo are independent,
  // so they are read together; the agenda is discarded below if the access
  // gate refuses. meetingWithRelations() is the shared tree (same ordering,
  // and it leaves out paste bodies, which the PDF never prints).
  const tenantId = await getTenantId();
  const [user, meeting, storedDistrictName, logoBytes] = await Promise.all([
    getAuthUser(),
    db.query.meetings.findFirst({
      where: eq(meetings.id, id),
      columns: { podcastScript: false },
      with: meetingWithRelations(),
    }),
    getDistrictName(),
    loadMeetingLogo(tenantId),
  ]);
  const userRole = user?.role ?? "PUBLIC";
  const requestedVersion = request.nextUrl.searchParams.get("version");
  // Board agenda PDF is available on all plans; board packet is pro-only.
  const boardVersion = requestedVersion === "board" && (userRole === "PLATFORM_ADMIN" || userRole === "SUPERUSER" || userRole === "ADMIN" || userRole === "BOARD_PRESIDENT" || userRole === "BOARD_MEMBER");

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // DRAFT/REVIEW meetings are not public, a district may require sign-in for
  // agendas at all, and a PUBLISHED meeting may still be embargoed until N
  // hours before it starts. Without this gate, anyone holding the meeting UUID
  // could pull the agenda PDF around all three.
  //
  // `"pdf"`: this is the one surface the PDF-only archive mode opens to
  // anonymous visitors. An anonymous caller always gets the public version
  // (boardVersion needs a board role), which lists each item's attachment
  // COUNT only — no file names or links — so it opens nothing Portal-only.
  if (await meetingAccessDenied(meeting, user, "pdf")) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const districtName = storedDistrictName || "School District";

  const { tocSections, meetingInfo } = buildAgendaModel(meeting, {
    districtName,
    boardVersion,
  });

  const pdfBytes = boardVersion
    ? await createBasicBoardAgenda(tocSections, meetingInfo, logoBytes)
    : await createBasicPublicAgenda(tocSections, meetingInfo, logoBytes);

  const fileName = agendaPdfFileName(meeting, boardVersion);

  return new NextResponse(Buffer.from(pdfBytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
