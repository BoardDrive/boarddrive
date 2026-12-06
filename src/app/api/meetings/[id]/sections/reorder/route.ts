import { readJson, findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sections } from "@/lib/db/schema";
import { asc, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { canCreateItem, canEditMeeting } from "@/lib/permissions";
import { requireUnfrozenStructure } from "@/lib/publish-freeze";
import { renumberMeetingSections, renumberSectionItems } from "@/lib/db/agenda-renumber";

/** Ceiling on what one reorder may touch — the same shape the UI can produce. */
const MAX_SECTIONS = 200;
const MAX_ITEMS_PER_SECTION = 500;

interface ItemOrder {
  id: string;
  sortOrder?: number;
  title?: string;
}

interface SectionOrder {
  id: string;
  sortOrder: number;
  title?: string;
  items?: ItemOrder[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validSortOrder(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Parse the body, or return the message explaining why it is unacceptable. */
function parseOrder(body: unknown): SectionOrder[] | string {
  if (!isRecord(body) || !Array.isArray(body.order)) {
    return "Body must contain an 'order' array of {id, sortOrder, title?, items?}";
  }
  if (body.order.length > MAX_SECTIONS) return "Too many sections";

  const parsed: SectionOrder[] = [];
  for (const raw of body.order) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !validSortOrder(raw.sortOrder)) {
      return "Each entry needs a string id and a non-negative sortOrder";
    }
    if (raw.title !== undefined && typeof raw.title !== "string") {
      return "Section title must be a string";
    }
    let items: ItemOrder[] | undefined;
    if (raw.items !== undefined) {
      if (!Array.isArray(raw.items)) return "Section items must be an array";
      if (raw.items.length > MAX_ITEMS_PER_SECTION) return "Too many items in one section";
      items = [];
      for (const rawItem of raw.items) {
        if (!isRecord(rawItem) || typeof rawItem.id !== "string") {
          return "Each item needs a string id";
        }
        if (rawItem.title !== undefined && typeof rawItem.title !== "string") {
          return "Item title must be a string";
        }
        if (rawItem.sortOrder !== undefined && !validSortOrder(rawItem.sortOrder)) {
          return "Item sortOrder must be a non-negative number";
        }
        items.push({
          id: rawItem.id,
          ...(rawItem.title !== undefined ? { title: rawItem.title } : {}),
          ...(rawItem.sortOrder !== undefined ? { sortOrder: rawItem.sortOrder } : {}),
        });
      }
    }
    parsed.push({
      id: raw.id,
      sortOrder: raw.sortOrder,
      ...(raw.title !== undefined ? { title: raw.title } : {}),
      ...(items !== undefined ? { items } : {}),
    });
  }
  return parsed;
}

/**
 * PUT /api/meetings/[id]/sections/reorder (SUPERUSER; ADMIN for items only)
 *
 * Rearranging items inside a section is an item edit, which ADMIN may make on
 * any item (`canEditItem`), so ADMIN is admitted here. Rearranging the
 * sections themselves is meeting structure, which stays SUPERUSER-only: a
 * payload that would change the section order is refused for anyone else.
 * (The editor's item drag sends just that one section — or, on a one-section
 * agenda, every section in its current order — so it never trips this.)
 *
 * Reposition an agenda in one request — the array order of `order` (and each
 * section's nested `items`) is the desired arrangement; the section numbers
 * and item letters that go with it are re-derived server-side by
 * {@link renumberMeetingSections}/{@link renumberSectionItems}, the same pass
 * every other mutating route uses. The `sortOrder`/`title` fields the payload
 * still carries are accepted for shape compatibility but no longer trusted —
 * this route used to write them straight to the database, which is what let
 * a stale client computation (or two interleaved drags) persist a wrong or
 * missing letter.
 *
 * Still one request instead of a PUT per section and a PUT per item: a
 * ten-section agenda with fifty items used to mean about sixty serial round
 * trips after a single drag, each re-resolving auth and re-checking the
 * meeting on a three-connection pool.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in result) return result.response;
  const { user } = result;
  const db = await getTenantDb();

  const { id: meetingId } = await params;

  const meetingResult = await findMeeting(db, meetingId, { id: true, status: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  // `sortOrder` and `title` are both notice fields: the order sections appear
  // in, and what they are called, are part of what a published agenda posted.
  // Setting either one at a time through PUT /sections/[id] is refused, but
  // this bulk path wrote the same columns with no check at all.
  const frozen = requireUnfrozenStructure(meeting.status);
  if (frozen) return frozen;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const parsed = parseOrder(bodyResult.body);
  if (typeof parsed === "string") {
    return NextResponse.json({ error: parsed }, { status: 400 });
  }

  // Neither a section's number nor an item's letter is taken from the
  // payload's `sortOrder`/`title` fields anymore (kept optional in the parsed
  // shape only for older callers) — position and labels are both re-derived
  // from array order by the same renumber pass every other write path uses,
  // inside one transaction.
  // Read outside the transaction only to decide permission; the transaction
  // re-reads before it writes.
  const before = await db.query.sections.findMany({
    where: eq(sections.meetingId, meetingId),
    orderBy: [asc(sections.sortOrder)],
    columns: { id: true, isPrivate: true },
  });
  if (!canEditMeeting(user)) {
    const payloadIds = new Set(parsed.map((s) => s.id));
    const coversAll = before.length > 0 && before.every((s) => payloadIds.has(s.id));
    if (coversAll) {
      const requested = parsed.map((s) => s.id).filter((sid) => before.some((b) => b.id === sid));
      if (requested.some((sid, i) => sid !== before[i].id)) {
        return NextResponse.json(
          { error: "Only a superuser can reorder sections" },
          { status: 403 }
        );
      }
    }
    const privacy = new Map(before.map((s) => [s.id, s.isPrivate]));
    for (const s of parsed) {
      if (!s.items || s.items.length === 0 || !privacy.has(s.id)) continue;
      if (!canCreateItem(user, privacy.get(s.id)!)) {
        return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
      }
    }
  }

  await db.transaction(async (tx) => {
    const currentSections = await tx.query.sections.findMany({
      where: eq(sections.meetingId, meetingId),
      columns: { id: true },
    });
    const currentIds = new Set(currentSections.map((s) => s.id));

    // Only treat the payload's array order as the new section arrangement
    // when it accounts for every section this meeting currently has — a
    // single-section "reorder this section's items" call (the common case)
    // sends just that one section, and must not be read as "move it first."
    const payloadIds = new Set(parsed.map((s) => s.id));
    const isFullSectionOrder =
      currentIds.size > 0 && [...currentIds].every((sid) => payloadIds.has(sid));
    if (isFullSectionOrder) {
      await renumberMeetingSections(
        tx,
        meetingId,
        parsed.map((s) => s.id)
      );
    }

    // Items are scoped to the section the payload nested them under, and that
    // section is confirmed to belong to this meeting first — a mismatched
    // pair renumbers nothing rather than reaching across the meeting.
    for (const s of parsed) {
      if (!s.items || s.items.length === 0 || !currentIds.has(s.id)) continue;
      await renumberSectionItems(
        tx,
        s.id,
        s.items.map((i) => i.id)
      );
    }
  });

  return NextResponse.json({ data: { success: true } });
}
