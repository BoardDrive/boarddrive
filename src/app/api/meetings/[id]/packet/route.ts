import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems, attachments, settings } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { generateBoardPacket } from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { meetingAccessDenied } from "@/lib/db/queries";
import { freeExportDenial } from "@/lib/plan-limits";

// Strict UUID v4-ish validator — matches the DB's uuid columns. Used to
// reject malformed `?exclude=` ids so we never feed user-supplied junk into
// the generator's Set lookups.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/meetings/[id]/packet — generate board packet on-demand (no worker needed)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthUser();
  const userRole = user?.role ?? "PUBLIC";
  const canDownload = userRole === "PLATFORM_ADMIN" || userRole === "SUPERUSER" || userRole === "ADMIN" || userRole === "BOARD_PRESIDENT" || userRole === "BOARD_MEMBER";

  if (!canDownload) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = await getTenantDb();

  const layoutParam = request.nextUrl.searchParams.get("layout");
  const layout: "appended" | "interleaved" =
    layoutParam === "interleaved" ? "interleaved" : "appended";

  // version=public produces a board packet without private items/sections so
  // it can be shared outside the board. Defaults to the board (full) packet.
  const versionParam = request.nextUrl.searchParams.get("version");
  const includePrivate = versionParam !== "public";

  const excludeParam = request.nextUrl.searchParams.get("exclude") ?? "";
  const excludedAttachmentIds = new Set<string>();
  if (excludeParam) {
    for (const raw of excludeParam.split(",")) {
      const id = raw.trim();
      if (!id) continue;
      if (!UUID_RE.test(id)) {
        return NextResponse.json({ error: "Invalid exclude id" }, { status: 400 });
      }
      excludedAttachmentIds.add(id);
    }
  }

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

  // The packet is the whole agenda plus every attachment, so it has to answer
  // the same status question the meeting itself does. This route had no status
  // gate at all: a board member outside the district's Review preview audience
  // could still pull the complete packet for a meeting in Review by id. Every
  // other role reaching this point already clears the gate for DRAFT and
  // REVIEW, so this changes nothing for them.
  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const districtSetting = await db.query.settings.findFirst({
    where: eq(settings.key, "districtName"),
  });
  const districtName = districtSetting?.value || "School District";

  // getTenantDb() above already throws if there is no tenant context, so this
  // is never actually null on a reachable path — the check exists to satisfy
  // the return type, not because it can happen here.
  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "No tenant context" }, { status: 400 });
  }
  const logoBytes = await loadMeetingLogo(tenantId);

  try {
    const pdfBytes = await generateBoardPacket(
      meeting as unknown as import("@/lib/types").Meeting,
      districtName,
      tenantId,
      includePrivate,
      logoBytes,
      { layout, excludedAttachmentIds },
    );
    const packetLabel = includePrivate ? "Packet" : "Public-Packet";
    const fileName = `${meeting.date}-${meeting.title.replace(/[^a-zA-Z0-9]/g, "-")}-${packetLabel}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName}"`,
      },
    });
  } catch (err) {
    console.error("[/api/meetings/[id]/packet] failed:", err);
    return NextResponse.json({ error: "Failed to generate packet" }, { status: 500 });
  }
}
