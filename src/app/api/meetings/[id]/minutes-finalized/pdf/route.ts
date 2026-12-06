/**
 * GET /api/meetings/[id]/minutes-finalized/pdf
 *
 * The minutes as a PDF — the agenda packet's header over the document.
 * Superusers only, like the page: the document carries closed session exactly
 * as the Word download does.
 *
 * Before step 3 there is no finalized document, so the draft is assembled the
 * way finalizing would (`buildFinalizedMinutesHtml`) and printed from that —
 * the PDF step 2 hands out is the document step 3 would start from.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { buildFinalizedMinutesPdf } from "@/ee";
import { loadMinutesExportSource } from "@/lib/minutes/export-source";
import { buildFinalizedMinutesHtml } from "@/lib/minutes/finalized-html";
import { minutesExportFileName } from "@/lib/minutes/export-filename";
import { getTenantSetting } from "@/lib/settings";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";
import { loadMinutesHeader } from "@/lib/pdf/logo";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { freeExportDenial } from "@/lib/plan-limits";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);

  const [source, meeting] = await Promise.all([
    loadMinutesExportSource(db, id, tenantId),
    db.query.meetings.findFirst({ where: eq(meetings.id, id), columns: { date: true } }),
  ]);
  if (source === "exported") {
    return NextResponse.json(
      { error: "These minutes have moved to Google Docs. Download them from there." },
      { status: 409 }
    );
  }
  if (!source || !meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const timeZone = resolveTimeZone(
    tenantId ? await getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId).catch(() => null) : null
  );

  try {
    const header = source.kind === "finalized" ? await loadMinutesHeader(tenantId).catch(() => undefined) : undefined;
    const pdf = await buildFinalizedMinutesPdf(
      source.kind === "finalized"
        ? {
            letterhead: source.letterhead,
            html: source.html,
            logoBytes: header?.logoBytes,
            headerLayout: header?.layout,
            headerSize: header?.size,
          }
        : {
            letterhead: source.args.letterhead,
            html: buildFinalizedMinutesHtml(source.args),
            logoBytes: source.args.logoBytes,
            headerLayout: source.args.headerLayout,
            headerSize: source.args.headerSize,
          }
    );
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${minutesExportFileName(meeting.date, "pdf", new Date(), timeZone)}"`,
      },
    });
  } catch (err) {
    console.error("[/api/meetings/[id]/minutes-finalized/pdf] render failed:", err);
    return NextResponse.json({ error: "The PDF could not be made." }, { status: 500 });
  }
}
