import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { generateSummaryPdf } from "@/ee";
import type { SummarySectionData } from "@/ee";
import { featureEnabled, requireFeature } from "@/lib/features-server";
import { canViewPrivateSection, canViewItem } from "@/lib/permissions";
import { getDistrictName, getReviewPreviewAudience, meetingHiddenFromViewer, hideAiForViewer } from "@/lib/db/queries";
import type { Role } from "@/lib/types";
import { splitItemTitle } from "@/lib/pdf/agenda-pdf";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { getTenantId } from "@/lib/tenant";

// GET /api/meetings/[id]/summary-pdf?version=board
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth();
  if ("response" in authResult) return authResult.response;

  const gate = await requireFeature("showSummary");
  if (gate) return gate;
  const userRole = authResult.user.role as Role;

  const { id } = await params;

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { podcastScript: false },
  });

  if (!meeting || meetingHiddenFromViewer(meeting.status, authResult.user, await getReviewPreviewAudience())) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const requestedVersion = request.nextUrl.searchParams.get("version");
  const isBoard = requestedVersion === "board" &&
    (userRole === "PLATFORM_ADMIN" || userRole === "SUPERUSER" || userRole === "ADMIN" || userRole === "BOARD_PRESIDENT" || userRole === "BOARD_MEMBER");
  const includePrivate = canViewPrivateSection(authResult.user);

  // AI-blind roles (READER, and STAFF on a published meeting) get nothing here.
  // This gate used to sit inside the board-role branch below, so these roles
  // fell straight through and received the AI summaries every other surface
  // strips for them — including summaries an admin had hidden from the board.
  if (hideAiForViewer(authResult.user, meeting.status)) {
    return NextResponse.json({ error: "Summary not available for this meeting" }, { status: 403 });
  }

  // Every non-admin role — board members and STAFF alike — additionally needs
  // this meeting toggled visible and the district's item summaries switched on.
  const isAdminTier =
    userRole === "PLATFORM_ADMIN" || userRole === "SUPERUSER" || userRole === "ADMIN";
  if (!isAdminTier) {
    if (!meeting.aiSummaryVisibleToBoard || !(await featureEnabled("aiItemSummaryEnabled"))) {
      return NextResponse.json({ error: "Summary not available for this meeting" }, { status: 403 });
    }
  }

  // Sections with their items in one query (it was one query per section),
  // read alongside the district name and logo.
  const [sectionRows, districtName, logoBytes] = await Promise.all([
    db.query.sections.findMany({
      where: eq(sections.meetingId, id),
      orderBy: [asc(sections.sortOrder)],
      columns: { title: true, isPrivate: true },
      with: {
        items: {
          orderBy: [asc(agendaItems.sortOrder)],
          columns: { title: true, itemSummary: true, createdBy: true },
        },
      },
    }),
    getDistrictName(),
    getTenantId().then(loadMeetingLogo),
  ]);

  const summarySections: SummarySectionData[] = sectionRows
    .filter((s) => includePrivate || !s.isPrivate)
    .map((s) => {
      const items = s.items
        // itemSummary, not aiSummary: this PDF renders the AI-generated
        // board summary, never the staffer's hand-typed Private note.
        .filter((i) => i.itemSummary)
        // STAFF see only their own items on a non-published meeting — the
        // same creator rule the agenda viewer applies. Without it a STAFF
        // user could read other authors' items through the summary PDF.
        .filter((i) => canViewItem(authResult.user, i, meeting.status))
        .map((i) => {
          const { letter, body } = splitItemTitle(i.title);
          return {
            title: body,
            summary: i.itemSummary!,
            letter,
          };
        });
      return { title: s.title, isPrivate: s.isPrivate, items };
    });

  const totalItems = summarySections.reduce((n, s) => n + s.items.length, 0);
  if (totalItems === 0) {
    return NextResponse.json({ error: "No summary available for this meeting" }, { status: 404 });
  }

  let pdfBytes: Uint8Array;
  try {
    pdfBytes = (await generateSummaryPdf({
      meetingTitle: meeting.title,
      meetingDate: meeting.date,
      meetingType: meeting.type,
      meetingTime: meeting.time || undefined,
      meetingLocation: meeting.location || undefined,
      districtName: districtName ?? "School District",
      isBoard,
      sections: summarySections,
      logoBytes,
    })) as unknown as Uint8Array;
  } catch (err) {
    console.error("[/api/meetings/[id]/summary-pdf] generation failed:", err);
    return NextResponse.json({ error: "Failed to generate summary PDF" }, { status: 500 });
  }

  const fileName = `${meeting.date}-${meeting.title.replace(/[^a-zA-Z0-9]/g, "-")}-Summary.pdf`;

  return new NextResponse(Buffer.from(pdfBytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
