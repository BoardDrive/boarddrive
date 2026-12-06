import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections } from "@/lib/db/schema";
import { eq, asc, and } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { canEditItem, canOverrideAiConsent } from "@/lib/permissions";
import { recordDisclosure } from "@/lib/disclosure-log";
import { recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import { redactBoardItem } from "@/lib/board-context";
import { summaryInputsFor, type SummaryTarget } from "@/lib/ai-summary-audience";
import { requireFeature } from "@/lib/features-server";
import { generateItemSummary, trackAiDispatch } from "@/ee";
import { requireAiQuota } from "@/lib/ai-quota";
import { bulletedTextToHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/generate-summary
// Generates an AI summary for a single agenda item (Pro only, requires edit permission).
// The client is responsible for waiting on in-flight attachment summaries before calling
// this endpoint — see the attachment-summary-status sibling route for polling state.
//
// Body: { target?: "description" | "aiSummary" | "itemSummary", mode?:
// "append" | "overwrite" }.
// Same prompt and inputs whichever it is — target only decides which column the
// (HTML-wrapped) result is written into. Defaults to "aiSummary" (the Private
// note) for backward compatibility with callers that send no body.
//
// "itemSummary" is the AI-generated board summary Summary Maker fills and the
// Board Summary PDF renders. It is a separate column from "aiSummary" on
// purpose: the two shared one field until they didn't, and Summary Maker —
// which skips any item whose target field already has text — could not tell a
// staffer's terse hand-typed note from a generated summary, so it passed over
// the item and shipped the note in the PDF instead.
//
// mode defaults to "overwrite" — Summary Maker's "Regenerate" explicitly wants
// that (see its own comment), and the item editor's Generate Summary flow
// always has too; only the add-item composer's inline Generate opts into
// "append", since a user typing there generally doesn't want the AI to erase
// what they already wrote.
// What the disclosure row says went out, by destination — the inputs differ
// (summaryInputsFor), so one label for all three misdescribed two of them.
const SEND_DETAIL: Record<SummaryTarget, string> = {
  description:
    "AI item description generated from public agenda content (no Private note, no board-only attachments)",
  aiSummary:
    "AI Private note generated from open-session agenda content (board audience: includes board-only attachments, redacted)",
  itemSummary:
    "AI board summary generated from open-session agenda content (board audience: includes the Private note and board-only attachments, redacted)",
};

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const gate = await requireFeature("aiItemSummaryEnabled");
  if (gate) return gate;

  // Charge this district's daily AI allowance. After the auth, plan, and
  // capability gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;

  const reqBody = await request.json().catch(() => ({}));
  const TARGETS = ["description", "aiSummary", "itemSummary"] as const;
  const target = TARGETS.find((t) => t === reqBody?.target) ?? "aiSummary";
  const mode = reqBody?.mode === "append" ? "append" : "overwrite";

  const { id: meetingId, sectionId, itemId } = await params;

  const meetingResult = await findMeeting(db, meetingId, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    with: {
      attachments: { orderBy: [asc(attachments.sortOrder)] },
    },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  if (!canEditItem(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  // This item's description and recommended action are about to leave for the
  // AI vendor unredacted. `canEditItem` is not the right gate for that: STAFF
  // pass it on their own items, and the item (or its section) may be closed
  // session. Same rule as an attachment upload — closed-session content needs
  // an administrator override, and the override is logged.
  const isClosedSession = section.isPrivate || item.isPrivate;

  // What the model is told, redacted, before anything is recorded as sent — a
  // redaction failure must not leave a disclosure row for a send that never
  // happened. What it may read depends on who will read the result: a
  // description is published, so it gets neither the Private note nor private
  // attachments (see ai-summary-audience.ts).
  const inputs = summaryInputsFor(target, item);
  let boardItem;
  try {
    boardItem = await redactBoardItem({
      title: item.title,
      description: item.description,
      recommendedAction: item.recommendedAction,
      privateNote: inputs.privateNote,
      attachments: inputs.attachments,
    });
  } catch (err) {
    console.error("[/api/.../generate-summary] redaction failed:", err);
    return NextResponse.json(
      { error: "Could not prepare this item for AI. Nothing was sent." },
      { status: 502 }
    );
  }

  // Whichever row records this send — the override row on closed-session
  // content, the ai_sent row otherwise — is the one that gets the model
  // stamped on it below. Both describe the same disclosure.
  let disclosureRowId: string | null = null;
  if (isClosedSession) {
    if (!canOverrideAiConsent(result.user)) {
      return NextResponse.json(
        {
          error:
            "AI processing of closed-session agenda items requires an administrator override.",
        },
        { status: 403 }
      );
    }
    disclosureRowId = await recordDisclosure({
      meetingId,
      agendaItemId: itemId,
      event: "consent_override",
      aiConsent: true,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      overrideByUserId: result.user.id,
      wasPrivate: true,
      detail: "AI item summary generated on closed-session content",
    });
  } else {
    disclosureRowId = await recordAiSend({
      meetingId,
      agendaItemId: itemId,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      detail: SEND_DETAIL[target],
    });
  }

  const isDecisionItem = item.recommendedActionType === "MOTION" && item.recommendedAction.trim().length > 0;

  // Stamped in a finally, not after a success: the row was written before the
  // send, and a generation that reached the vendor and then failed disclosed
  // this item's prose just the same.
  const summary = await trackAiDispatch(
    () =>
      generateItemSummary(boardItem, isDecisionItem) as Promise<string | null>,
    (dispatch) => stampAiSend(disclosureRowId, dispatch)
  );

  if (!summary || summary.trim() === "SKIP") {
    return NextResponse.json({ error: "Not enough content to generate a summary" }, { status: 422 });
  }

  const html = sanitizeRichTextForStorage(bulletedTextToHtml(summary.trim()));

  // Both halves are already sanitized individually, so concatenating them is
  // still safe HTML — no re-sanitizing the existing value needed.
  const existing = item[target];
  const combined = mode === "append" && existing ? `${existing}${html}` : html;

  const now = new Date();
  const columnUpdate =
    target === "description"
      ? { description: combined }
      : target === "itemSummary"
      ? { itemSummary: combined, itemSummaryAt: now }
      : { aiSummary: combined, aiSummaryAt: now };

  const [updated] = await db
    .update(agendaItems)
    .set({ ...columnUpdate, updatedAt: now })
    .where(and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)))
    .returning();

  return NextResponse.json({ data: updated });
}
