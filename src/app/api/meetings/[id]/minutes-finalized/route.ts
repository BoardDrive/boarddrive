/**
 * GET/POST/PUT/DELETE /api/meetings/[id]/minutes-finalized
 *
 * Finalize a meeting's draft minutes into one document edited in BoardDrive —
 * the in-app alternative to "Open in Google", chosen per district by
 * `minutesFinishIn`. Same one-way door (`src/lib/minutes/finalized-doc.ts`):
 *
 *   POST    assemble the draft into the document and freeze the fields
 *   PUT     save the document (the editor's autosave)
 *   DELETE  "Return to draft": drop the document, unfreeze the fields — only
 *           while it is unedited, so the way back never discards work
 *
 * A meeting has at most one of the two documents. POST refuses while a Google
 * export exists, and the Google route refuses while this one does.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq, ne, or, sql, type SQL } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { minutesFinalized, minutesGoogleDocs } from "@/lib/db/schema";
import { buildMinutesDocxArgs } from "@/lib/minutes/docx-args";
import { buildFinalizedMinutesHtml } from "@/lib/minutes/finalized-html";
import { loadMinutesFinalized } from "@/lib/minutes/finalized-server";
import { MINUTES_FINALIZED_MAX_HTML, parseLetterhead } from "@/lib/minutes/finalized-doc";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";

const TAG = "[/api/meetings/[id]/minutes-finalized]";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  return NextResponse.json({ finalized: await loadMinutesFinalized(db, id) });
}

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);

  // Already finalized — hand back what exists, so a double click on a slow
  // request lands on the same document rather than rebuilding it over edits.
  const existing = await loadMinutesFinalized(db, id);
  if (existing) return NextResponse.json({ finalized: existing, created: false });

  const exported = await db.query.minutesGoogleDocs.findFirst({
    where: eq(minutesGoogleDocs.meetingId, id),
    columns: { id: true },
  });
  if (exported) {
    return NextResponse.json(
      { error: "These minutes have already moved to Google Docs." },
      { status: 409 }
    );
  }

  const args = await buildMinutesDocxArgs(db, id, tenantId);
  if (!args) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  try {
    // The unique meeting_id decides a race: the second insert does nothing and
    // both callers read back the one document.
    await db
      .insert(minutesFinalized)
      .values({ meetingId: id, html: buildFinalizedMinutesHtml(args), finalizedBy: result.user.id })
      .onConflictDoNothing({ target: minutesFinalized.meetingId });
  } catch (err) {
    console.error(`${TAG} finalize failed:`, err);
    return NextResponse.json(
      { error: "The minutes could not be finalized. Nothing was changed — please try again." },
      { status: 500 }
    );
  }

  const finalized = await loadMinutesFinalized(db, id);
  return NextResponse.json({ finalized, created: true });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const body = await request.json().catch(() => null);
  const hasHtml = body && "html" in body;
  const hasLetterhead = body && "letterhead" in body;
  if (!hasHtml && !hasLetterhead) {
    return NextResponse.json({ error: "Nothing to save." }, { status: 400 });
  }
  if (hasHtml && typeof body.html !== "string") {
    return NextResponse.json({ error: "html must be a string" }, { status: 400 });
  }
  if (hasHtml && body.html.length > MINUTES_FINALIZED_MAX_HTML) {
    return NextResponse.json({ error: "The document is too large to save." }, { status: 400 });
  }
  const letterhead = hasLetterhead ? parseLetterhead(body.letterhead) : null;
  if (hasLetterhead && !letterhead) {
    return NextResponse.json({ error: "letterhead must be an object of strings" }, { status: 400 });
  }

  const { id } = await params;
  const db = await getTenantDb();

  // Only a save that changes the document counts. updatedAt moving past
  // createdAt is what "edited" means (loadMinutesFinalized), and the editor
  // also saves on changes that end where they started.
  const now = new Date();
  const set: Partial<typeof minutesFinalized.$inferInsert> = { updatedAt: now };
  const changed: SQL[] = [];
  if (hasHtml) {
    const clean = sanitizeRichTextForStorage(body.html);
    set.html = clean;
    changed.push(ne(minutesFinalized.html, clean));
  }
  if (letterhead) {
    set.letterhead = letterhead;
    changed.push(
      sql`${minutesFinalized.letterhead} is distinct from ${JSON.stringify(letterhead)}::jsonb`
    );
  }
  const updated = await db
    .update(minutesFinalized)
    .set(set)
    .where(and(eq(minutesFinalized.meetingId, id), or(...changed)))
    .returning({ id: minutesFinalized.id });
  if (updated.length > 0) {
    return NextResponse.json({ updatedAt: now.toISOString(), edited: true });
  }

  const current = await loadMinutesFinalized(db, id);
  if (!current) {
    // Returned to draft in another tab. Saving here would recreate a document
    // a colleague just chose to throw away.
    return NextResponse.json(
      { error: "These minutes are no longer finalized. Reload to edit the draft." },
      { status: 404 }
    );
  }
  return NextResponse.json({ updatedAt: current.updatedAt, edited: current.edited });
}

/**
 * "Return to draft" — for a finalize nobody meant yet. Refused once the
 * document has been edited: going back then would discard that work, and the
 * fields can do nothing the document cannot.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();

  const current = await loadMinutesFinalized(db, id);
  if (!current) {
    return NextResponse.json({ error: "These minutes are not finalized." }, { status: 404 });
  }
  if (current.edited) {
    return NextResponse.json(
      { error: "This document has been edited, so it can no longer go back to the draft." },
      { status: 409 }
    );
  }

  // Unedited is re-checked in the delete itself, so a save landing between the
  // read above and here is not thrown away.
  const deleted = await db
    .delete(minutesFinalized)
    .where(
      and(eq(minutesFinalized.meetingId, id), eq(minutesFinalized.updatedAt, minutesFinalized.createdAt))
    )
    .returning({ id: minutesFinalized.id });
  if (deleted.length === 0) {
    return NextResponse.json(
      { error: "This document has been edited, so it can no longer go back to the draft." },
      { status: 409 }
    );
  }

  // The row was the only record that it happened — the log is the trail.
  console.log(`${TAG} meeting ${id} returned to draft by user ${result.user.id}`);
  return NextResponse.json({ finalized: null });
}
