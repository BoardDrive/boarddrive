/**
 * "Ask this document" (beta): one question about one attachment, answered
 * from its pages. See src/ee/documents/ask-document.ts for what leaves and to
 * whom; the cheap "may I ask?" check the viewer makes on open is ./status, on
 * its own path so it stays off the rate limiter's AI tier (which a school
 * behind one IP shares).
 *
 * Gates, cheapest first (./_gate.ts), shared with ./status: a signed-in member
 * in a role that may ask (`canAskDocuments`), the capability (plan, platform
 * beta grant, district switch, master AI switch), the district's per-person
 * list, the file's own access rule (src/lib/attachments/attachment-access.ts —
 * the one the file route uses), the rule that hides AI content from READER and
 * from STAFF on a published meeting, then the file itself: a stored PDF whose
 * uploader let AI read it, in a district that has not since said "never".
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAiQuota } from "@/lib/ai-quota";
import { askDocument, sanitizeDocumentChatHistory, DOCUMENT_QUESTION_MAX_CHARS } from "@/ee";
import { askGate, notFound } from "./_gate";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const { attachmentId } = await params;

  let body: { question?: unknown; history?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return NextResponse.json({ error: "Ask a question." }, { status: 400 });
  if (question.length > DOCUMENT_QUESTION_MAX_CHARS) {
    return NextResponse.json(
      { error: `Questions can be up to ${DOCUMENT_QUESTION_MAX_CHARS} characters.` },
      { status: 400 }
    );
  }

  const g = await askGate(attachmentId);
  if (g.kind === "not-found") return notFound();
  if (g.kind === "hidden") {
    return g.response ?? NextResponse.json({ error: "You can't ask questions about this file." }, { status: 403 });
  }
  if (g.kind === "unavailable") {
    return NextResponse.json({ error: "This file can't be asked about.", reason: g.reason }, { status: 409 });
  }

  // Charged before the file is read: a scan still costs a parse, and the
  // allowance is what bounds a person asking in a loop.
  const quota = await requireAiQuota();
  if (quota) return quota;

  try {
    const result = await askDocument({
      tenantId: g.tenantId,
      attachmentId: g.file.id,
      fileName: g.file.fileName,
      meetingId: g.file.meetingId,
      agendaItemId: g.file.agendaItemId,
      actorUserId: g.user.id,
      boardOnly: g.file.boardOnly,
      question,
      history: sanitizeDocumentChatHistory(body.history),
    });
    if (!result.ok) {
      if (result.reason === "no-text") {
        return NextResponse.json({ error: "This file has no readable text.", reason: "no-text" }, { status: 409 });
      }
      return NextResponse.json({ error: "Couldn't answer that just now. Try again." }, { status: 502 });
    }
    return NextResponse.json({
      answer: result.answer,
      pages: result.pages,
      ...(result.byKeywords ? { byKeywords: true } : {}),
    });
  } catch (err) {
    // Redaction fails closed by throwing; nothing was sent in that case.
    console.error("[/api/attachments/ask] failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Couldn't answer that just now. Try again." }, { status: 502 });
  }
}
