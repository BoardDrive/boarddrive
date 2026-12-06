import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, meetings, sections } from "@/lib/db/schema";
import { requireRole } from "@/lib/api-auth";
import { AI_REVIEW_ROLES } from "@/lib/permissions";
import { requireFeature } from "@/lib/features-server";
import { requireUnfrozenFields } from "@/lib/publish-freeze";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";

const FIXABLE_FIELDS = [
  "title",
  "description",
  "recommendedAction",
  "aiSummary",
  "itemSummary",
] as const;
type FixableField = (typeof FIXABLE_FIELDS)[number];

const FIX_EDIT_MAX_LENGTH = 2000;
const FIX_MAX_EDITS = 20;

interface FixEdit {
  find: string;
  replace: string;
}

function parseEdits(raw: unknown): FixEdit[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > FIX_MAX_EDITS) return null;
  const edits: FixEdit[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const find = e.find;
    const replace = e.replace;
    if (typeof find !== "string" || find.length === 0 || find.length > FIX_EDIT_MAX_LENGTH) return null;
    if (typeof replace !== "string" || replace.length > FIX_EDIT_MAX_LENGTH) return null;
    edits.push({ find, replace });
  }
  return edits;
}

/**
 * POST /api/meetings/[id]/items/[itemId]/apply-ai-fix
 *
 * Applies one AI Quality Review "fix" — a spelling finding's find/replace
 * edits for a single item field. Its own narrow route rather than a call
 * into the general item PUT: it accepts exactly the edits a finding named,
 * from a caller (the review panel) that already resolved which finding this
 * is, and nothing else about the item moves.
 *
 * Each edit is applied against the field's CURRENT value, read fresh from
 * the DB here — never against a "complete corrected text" snapshot the model
 * generated back when the review ran. That matters because the review and
 * the click can be minutes or reruns apart: if the field changed in between,
 * a stale full-text replacement would silently clobber whatever changed it.
 * A find/replace only touches the exact text it names, and refuses outright
 * if that text is no longer there.
 *
 * Gated the same as the review itself — this button only ever appears inside
 * that panel, so reaching this route without having passed that gate first
 * isn't a case the UI produces, only a case the API still has to refuse.
 *
 * itemId alone is enough to resolve the item's section and meeting (one join,
 * same shape as the item PUT route), so the panel never needs to know or send
 * a sectionId — a finding's scope only ever carries itemId.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  const auth = await requireRole(...AI_REVIEW_ROLES);
  if ("response" in auth) return auth.response;

  const gate = await requireFeature("aiMeetingFeedbackEnabled", { meetingId: (await params).id });
  if (gate) return gate;

  const { id: meetingId, itemId } = await params;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const field = body.field;
  if (typeof field !== "string" || !FIXABLE_FIELDS.includes(field as FixableField)) {
    return NextResponse.json({ error: "Invalid field" }, { status: 400 });
  }
  const edits = parseEdits(body.edits);
  if (!edits) {
    return NextResponse.json({ error: "Invalid edits" }, { status: 400 });
  }

  const db = await getTenantDb();

  const [scope] = await db
    .select({
      meetingStatus: meetings.status,
      item: agendaItems,
    })
    .from(agendaItems)
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .innerJoin(meetings, eq(sections.meetingId, meetings.id))
    .where(and(eq(agendaItems.id, itemId), eq(sections.meetingId, meetingId)))
    .limit(1);

  if (!scope) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  const current = String((scope.item as unknown as Record<string, unknown>)[field] ?? "");

  // Apply each edit against the field as it stands right now, not a snapshot
  // from when the review ran. Refuse rather than partially apply if any
  // `find` is no longer present — the item has changed since this finding
  // was generated, and guessing at intent here is worse than asking for a
  // re-run.
  let value = current;
  for (const edit of edits) {
    if (!value.includes(edit.find)) {
      return NextResponse.json(
        {
          error: `The text "${edit.find}" was not found in this field — it may have already been edited. Try re-running the quality review.`,
        },
        { status: 409 }
      );
    }
    value = value.replaceAll(edit.find, edit.replace);
  }

  if (field === "title" && value.length > 500) {
    return NextResponse.json({ error: "Title too long" }, { status: 400 });
  }

  // description, aiSummary and itemSummary are stored sanitized, same as the
  // item PUT route; title and recommendedAction are plain strings.
  if (field === "description" || field === "aiSummary" || field === "itemSummary") {
    value = sanitizeRichTextForStorage(value);
  }

  // title is the one fixable field that also carries public notice — refuse
  // on a published/archived meeting exactly as the item PUT route would.
  const frozen = requireUnfrozenFields(
    scope.meetingStatus,
    "item",
    { [field]: value },
    scope.item as unknown as Record<string, unknown>
  );
  if (frozen) return frozen;

  const [updated] = await db
    .update(agendaItems)
    .set({ [field]: value, updatedAt: new Date() })
    .where(eq(agendaItems.id, itemId))
    .returning();

  return NextResponse.json({ data: updated });
}
