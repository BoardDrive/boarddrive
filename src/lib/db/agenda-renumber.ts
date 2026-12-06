import { asc, eq } from "drizzle-orm";
import { agendaItems, sections } from "@/lib/db/schema";
import { toAlpha, splitTitle } from "@/lib/agenda-titles";
import type { TenantDatabase } from "@/lib/db/tenant-db";

/**
 * The one shape every call site actually needs — satisfied by both a
 * `TenantDatabase` and the `tx` a `db.transaction(async (tx) => ...)`
 * callback receives, so callers can pass either.
 */
type AgendaDb = Pick<TenantDatabase, "update"> & {
  query: Pick<TenantDatabase["query"], "agendaItems" | "sections">;
};

export interface RenumberedRow {
  id: string;
  sortOrder: number;
  title: string;
}

/**
 * Placeholder `sortOrder` for an insert/move that must sort after every
 * existing row until the renumber pass below replaces it with a dense
 * value — must fit Postgres `integer` (`sort_order` is int4, not bigint),
 * so `Number.MAX_SAFE_INTEGER` overflows it. This is int4's own max.
 */
export const SORT_ORDER_APPEND = 2147483647;

/**
 * The rows whose stored title or position differs from what the renumber pass
 * computed. Writing only these keeps a rename to one UPDATE instead of one per
 * row in the section, and leaves the untouched rows unlocked.
 */
export function changedRows(
  rows: RenumberedRow[],
  stored: Map<string, { title: string; sortOrder: number }>
): RenumberedRow[] {
  return rows.filter((row) => {
    const before = stored.get(row.id);
    return !before || before.title !== row.title || before.sortOrder !== row.sortOrder;
  });
}

/**
 * The single place that decides an agenda item's sortOrder and its "A. " /
 * "B. " letter. Anything that changes an item's position, section, or title
 * must go through this instead of computing either by hand — every prior
 * call site re-derived the letter from `toAlpha(index)` and the position from
 * a separately hand-tracked index, and the two drifted apart the moment one
 * write path forgot the letter or a race let two writes pick the same index.
 *
 * Reads the section's current rows fresh (inside the caller's transaction,
 * so a concurrent write is either fully visible or not yet committed — never
 * half of it), assigns a dense 0-based sortOrder, and derives the letter from
 * that same index in the same pass. The two can no longer disagree because
 * they're computed together, once, here.
 *
 * `order` — the desired arrangement (e.g. a drag result), as item ids. Any
 * current item missing from it is appended at the end rather than dropped,
 * which is what makes this safe to call with a stale/partial list. Omit it
 * entirely to just close gaps and fix letters without moving anything, e.g.
 * after a delete or a plain content edit.
 */
export async function renumberSectionItems(
  db: AgendaDb,
  sectionId: string,
  order?: string[]
): Promise<RenumberedRow[]> {
  const current = await db.query.agendaItems.findMany({
    where: eq(agendaItems.sectionId, sectionId),
    orderBy: [asc(agendaItems.sortOrder)],
    columns: { id: true, title: true, sortOrder: true },
  });
  if (current.length === 0) return [];

  const byId = new Map(current.map((item) => [item.id, item]));
  const sequence = (order ?? []).filter((id) => byId.has(id));
  for (const item of current) {
    if (!sequence.includes(item.id)) sequence.push(item.id);
  }

  const rows: RenumberedRow[] = sequence.map((id, index) => ({
    id,
    sortOrder: index,
    title: `${toAlpha(index)}. ${splitTitle(byId.get(id)!.title).name}`,
  }));

  await Promise.all(
    changedRows(rows, byId).map((row) =>
      db
        .update(agendaItems)
        .set({ sortOrder: row.sortOrder, title: row.title })
        .where(eq(agendaItems.id, row.id))
    )
  );

  return rows;
}

/** Same job as {@link renumberSectionItems}, one level up: a meeting's sections. */
export async function renumberMeetingSections(
  db: AgendaDb,
  meetingId: string,
  order?: string[]
): Promise<RenumberedRow[]> {
  const current = await db.query.sections.findMany({
    where: eq(sections.meetingId, meetingId),
    orderBy: [asc(sections.sortOrder)],
    columns: { id: true, title: true, sortOrder: true },
  });
  if (current.length === 0) return [];

  const byId = new Map(current.map((s) => [s.id, s]));
  const sequence = (order ?? []).filter((id) => byId.has(id));
  for (const s of current) {
    if (!sequence.includes(s.id)) sequence.push(s.id);
  }

  // Sections are numbered from 1 ("1. Opening"), matching the label every
  // other reader in the app already expects — unlike items, whose letter has
  // no fixed relationship to a 0 vs 1-based sortOrder, so there's no existing
  // convention to preserve.
  const rows: RenumberedRow[] = sequence.map((id, index) => ({
    id,
    sortOrder: index + 1,
    title: `${index + 1}. ${splitTitle(byId.get(id)!.title).name}`,
  }));

  await Promise.all(
    changedRows(rows, byId).map((row) =>
      db.update(sections).set({ sortOrder: row.sortOrder, title: row.title }).where(eq(sections.id, row.id))
    )
  );

  return rows;
}
