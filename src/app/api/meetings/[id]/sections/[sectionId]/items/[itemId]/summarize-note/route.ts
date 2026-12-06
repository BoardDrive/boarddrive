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
import { requireFeature } from "@/lib/features-server";
import { generateItemSummary, summarizeDictation, trackAiDispatch } from "@/ee";
import { requireAiQuota } from "@/lib/ai-quota";
import { bulletedTextToHtml, plainTextToParagraphHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import {
  DICTATION_MAX_TRANSCRIPT_CHARS,
  DICTATION_MAX_WORDS,
  DICTATION_MIN_WORDS,
} from "@/lib/constants";

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/summarize-note
// Writes the Private note with AI, from one of three sources, at a length the
// user picked.
//
// Body: { source, transcript?, text?, targetWords }
//   - "dictation": summarize a note the user just spoke. The transcript is in
//     the body because it was produced by on-device recognition in their
//     browser (src/lib/speech/dictation.ts) and has never been stored.
//   - "item": summarize what the item already holds — title, description,
//     recommended action, and any attachment summaries — read off the row.
//   - "note": condense the text already in the Private note, sent in the body
//     rather than read from the row so unsaved edits are what gets condensed.
//     This is the source that works on every browser: where our own dictation
//     cannot run, the user dictates with their operating system's own
//     dictation — on-device on Windows (Voice Access) and iOS — straight into
//     the field, and this shortens it.
//
// One route for all three because everything around the model call is
// identical: the same capability gate, the same quota, the same permission
// check, the same disclosure row. Only the sentence handed to the model
// differs.
//
// `target` (default "note") names the field the result is for. "description"
// is the public Description: dictated text only (it has its own Generate for
// the item path), condensed with a prompt written for the public agenda — no
// students or private individuals, no first person — instead of the private
// note's keep-every-name one.
//
// Writes NOTHING, whichever source. The result goes back for the user to review and
// insert, because the Private note in front of them may hold unsaved edits
// that a server-side write would discard. This is the one behavioural
// difference from the older generate-summary sibling, which persists its
// result — that route still serves the Description field.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const gate = await requireFeature("aiItemSummaryEnabled");
  if (gate) return gate;

  const quota = await requireAiQuota();
  if (quota) return quota;

  if (!generateItemSummary || !summarizeDictation) {
    return NextResponse.json({ error: "AI not available" }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));

  const SOURCES = ["dictation", "item", "note"] as const;
  type Source = (typeof SOURCES)[number];
  const source = SOURCES.find((s) => s === body?.source) as Source | undefined;
  if (!source) {
    return NextResponse.json(
      { error: `source must be one of ${SOURCES.join(", ")}` },
      { status: 400 }
    );
  }

  const TARGETS = ["note", "description"] as const;
  type Target = (typeof TARGETS)[number];
  const target: Target | undefined =
    body?.target === undefined ? "note" : TARGETS.find((t) => t === body.target);
  if (!target) {
    return NextResponse.json(
      { error: `target must be one of ${TARGETS.join(", ")}` },
      { status: 400 }
    );
  }
  if (target === "description" && source !== "dictation") {
    return NextResponse.json(
      { error: "Only dictated text can be condensed into the description" },
      { status: 400 }
    );
  }

  // The two body-carried sources validate identically — both are prose the
  // client is handing us, and both feed the same model call.
  const prose =
    source === "dictation"
      ? typeof body?.transcript === "string"
        ? body.transcript.trim()
        : ""
      : source === "note"
      ? typeof body?.text === "string"
        ? body.text.trim()
        : ""
      : "";
  if (source !== "item") {
    if (!prose) {
      return NextResponse.json(
        {
          error:
            source === "dictation"
              ? "No dictated text to summarize"
              : "There's nothing in the note to summarize",
        },
        { status: 400 }
      );
    }
    if (prose.length > DICTATION_MAX_TRANSCRIPT_CHARS) {
      return NextResponse.json(
        { error: "That's too long to summarize. Trim it and try again." },
        { status: 400 }
      );
    }
  }

  const targetWords = body?.targetWords;
  if (
    typeof targetWords !== "number" ||
    !Number.isInteger(targetWords) ||
    targetWords < DICTATION_MIN_WORDS ||
    targetWords > DICTATION_MAX_WORDS
  ) {
    return NextResponse.json(
      {
        error:
          `Word target must be a whole number between ${DICTATION_MIN_WORDS} and ${DICTATION_MAX_WORDS}`,
      },
      { status: 400 }
    );
  }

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

  // Content is about to leave for the AI vendor unredacted — the item's own
  // prose on the "item" path, words the user spoke on the "dictation" path,
  // whatever is in the field on the "note" path.
  // `canEditItem` is not the right gate for that: STAFF pass it on their own
  // items, and the item (or its section) may be closed session. Closed-session
  // content needs an administrator override, and the override is logged.
  const isClosedSession = section.isPrivate || item.isPrivate;

  // The "item" path summarizes the item itself, redacted like every other board
  // tool, and before anything is recorded as sent. The Private note is left out
  // on purpose: this route is what writes it. Dictation and note text are the
  // author's own words for the note and go through as typed.
  let boardItem;
  if (source === "item") {
    try {
      boardItem = await redactBoardItem({
        title: item.title,
        description: item.description,
        recommendedAction: item.recommendedAction,
        attachments: item.attachments,
      });
    } catch (err) {
      console.error("[/api/.../summarize-note] redaction failed:", err);
      return NextResponse.json(
        { error: "Could not prepare this item for AI. Nothing was sent." },
        { status: 502 }
      );
    }
  }
  const fieldLabel = target === "description" ? "Description" : "Private note";
  const sourceLabel =
    source === "dictation"
      ? target === "description"
        ? "a dictated description"
        : "a dictated private note"
      : source === "note"
      ? "the note's own text"
      : "this item's own content";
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
      detail: `${fieldLabel} written from ${sourceLabel} on closed-session content`,
    });
  } else {
    disclosureRowId = await recordAiSend({
      meetingId,
      agendaItemId: itemId,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      detail: `${fieldLabel} written from ${sourceLabel}`,
    });
  }

  const isDecisionItem =
    item.recommendedActionType === "MOTION" && item.recommendedAction.trim().length > 0;

  // Stamped in a finally, not after a success: the row was written before the
  // send, and a generation that reached the vendor and then failed disclosed
  // the content just the same.
  const summary = await trackAiDispatch(
    () =>
      (source !== "item"
        ? // Same prompt for both prose sources: text a user dictated through
          // their OS carries exactly the disfluency dictation_summary exists
          // to read past, and the prompt is harmless on prose typed cleanly.
          summarizeDictation(prose, targetWords, target)
        : generateItemSummary(boardItem!, isDecisionItem, targetWords)) as Promise<string | null>,
    (dispatch) => stampAiSend(disclosureRowId, dispatch)
  );

  if (!summary || summary.trim() === "SKIP") {
    return NextResponse.json(
      {
        error:
          source === "dictation"
            ? "There wasn't enough in that dictation to summarize"
            : source === "note"
            ? "There wasn't enough in the note to summarize"
            : "Not enough content in this item to generate a summary",
      },
      { status: 422 }
    );
  }

  const text = summary.trim();
  return NextResponse.json({
    // Wrapped in `data` because that is what api-client's `request` unwraps.
    data: {
      // Plain text for the modal's preview, HTML for insertion into the editor
      // — the same wrap-and-sanitize generate-summary applies before storing.
      summary: text,
      // Only the item prompt asks for bullets; dictation stays prose.
      html: sanitizeRichTextForStorage(
        source === "item" ? bulletedTextToHtml(text) : plainTextToParagraphHtml(text)
      ),
    },
  });
}
