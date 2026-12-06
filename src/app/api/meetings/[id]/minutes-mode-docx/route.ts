import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { requireRole } from "@/lib/api-auth";
import { getTenantId } from "@/lib/tenant";
import { eq } from "drizzle-orm";
import { buildFinalizedMinutesDocx, buildMinutesModeDocx } from "@/ee";
import { minutesFinalized } from "@/lib/db/schema";
import { parseLetterhead } from "@/lib/minutes/finalized-doc";
import { buildMinutesDocxArgs } from "@/lib/minutes/docx-args";
import { minutesExportFileName } from "@/lib/minutes/export-filename";
import { freeExportDenial } from "@/lib/plan-limits";

// GET /api/meetings/[id]/minutes-mode-docx
// Renders the per-item Minutes Mode data (notes + motion + vote summary) into
// a single Word document.
//
// What goes INTO that document is assembled by `buildMinutesDocxArgs`, shared
// with the Google Doc export — the two produce the same bytes, and a change to
// a letterhead override or a fallback reaches both or neither.
//
// Once a meeting's minutes are finalized, that document is the record and the
// rows are a frozen copy — so this serves the finalized document instead.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId();

  const args = await buildMinutesDocxArgs(db, id, tenantId);
  if (!args) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const finalized = await db.query.minutesFinalized.findFirst({
    where: eq(minutesFinalized.meetingId, id),
    columns: { html: true, letterhead: true },
  });
  const buffer = finalized
    ? await buildFinalizedMinutesDocx({
        letterhead: parseLetterhead(finalized.letterhead) ?? args.letterhead,
        html: finalized.html,
        logoBytes: args.logoBytes,
        headerLayout: args.headerLayout,
        headerSize: args.headerSize,
      })
    : await buildMinutesModeDocx(args);

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${minutesExportFileName(args.meetingDate, "docx", new Date(), args.timeZone)}"`,
    },
  });
}
