/**
 * POST /api/meetings/[id]/minutes-finalized/google-doc
 *
 * Put a COPY of the finalized minutes into Google Docs. Unlike "Open in
 * Google" on the draft, this is not a door: the finalized document stays the
 * minutes, nothing is frozen, and nothing typed in the copy comes back. Each
 * export is a fresh copy of the document as it stands, so nothing is
 * recorded — a stored "the" Doc would only go stale as the minutes change.
 *
 * Where it lands follows the same "Save to" choice as the draft export
 * (`resolveMinutesExportTarget`): the meeting's folder in the district's
 * Shared Drive, or a folder the exporter picked in their own Drive. A copy is
 * not shared with anyone — it is a snapshot, and the minutes here stay the
 * record.
 *
 * Before step 3 it copies the draft instead — the same document the Word
 * download makes from the rows — so step 2 offers the copy too. It is still a
 * snapshot, not the hand-over: nothing is frozen and nothing is recorded.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { meetings } from "@/lib/db/schema";
import { buildFinalizedMinutesDocx, buildMinutesModeDocx } from "@/ee";
import { loadMinutesExportSource } from "@/lib/minutes/export-source";
import { minutesDocxFileName } from "@/lib/minutes/docx-args";
import { loadMinutesHeader } from "@/lib/pdf/logo";
import { uploadAsGoogleDoc } from "@/lib/google/drive";
import { parseMinutesGoogleDocTargetRequest } from "@/lib/minutes/google-doc-target";
import { resolveMinutesExportTarget } from "@/lib/minutes/google-doc-target-server";
import { freeExportDenial } from "@/lib/plan-limits";

const TAG = "[/api/meetings/[id]/minutes-finalized/google-doc]";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const targetRequest = parseMinutesGoogleDocTargetRequest(await request.json().catch(() => null));
  if (targetRequest && "error" in targetRequest) {
    return NextResponse.json({ error: targetRequest.error }, { status: 400 });
  }

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);

  const [source, meeting] = await Promise.all([
    loadMinutesExportSource(db, id, tenantId),
    db.query.meetings.findFirst({
      where: eq(meetings.id, id),
      columns: { date: true, driveFolderId: true },
    }),
  ]);
  if (source === "exported") {
    return NextResponse.json(
      { error: "These minutes have already moved to Google Docs." },
      { status: 409 }
    );
  }
  if (!source || !meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  const resolved = await resolveMinutesExportTarget({
    request: targetRequest,
    tenantId,
    userId: result.user.id,
    driveFolderId: meeting.driveFolderId,
    noAccountError:
      "Your account isn't connected to Google Drive yet. Sign in with Google, then try again.",
  });
  if ("response" in resolved) return resolved.response;
  const { auth, location, parentFolderId } = resolved.target;

  try {
    const header = source.kind === "finalized" ? await loadMinutesHeader(tenantId).catch(() => undefined) : undefined;
    const docx =
      source.kind === "finalized"
        ? await buildFinalizedMinutesDocx({
            letterhead: source.letterhead,
            html: source.html,
            logoBytes: header?.logoBytes,
            headerLayout: header?.layout,
            headerSize: header?.size,
          })
        : await buildMinutesModeDocx(source.args);
    const name = minutesDocxFileName(meeting.date).replace(/\.docx$/i, "");
    const uploaded = await uploadAsGoogleDoc(auth, name, DOCX_MIME, docx, parentFolderId);
    return NextResponse.json({ webViewLink: uploaded.webViewLink, location });
  } catch (err) {
    console.error(`${TAG} upload to ${location} Drive failed:`, err);
    return NextResponse.json(
      { error: "Google Drive refused the upload. Try again in a moment." },
      { status: 502 }
    );
  }
}
