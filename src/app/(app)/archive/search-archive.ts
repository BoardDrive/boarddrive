/**
 * The archive search. Not itself a server action: the page defines the action
 * and runs this inside the district it rendered for (see page.tsx), because a
 * signed-out visitor's action post carries no district of its own.
 */
import { getAuthUser } from "@/lib/api-auth";
import {
  getArchivedMeetings,
  getAvailableSchoolYears,
  getArchivePortalMeetingId,
  getPublicArchiveMode,
  pdfOnlyArchiveResult,
  type ArchiveFilters,
  type ArchiveSearchResult,
} from "@/lib/db/queries";

export async function runArchiveSearch(filters: ArchiveFilters): Promise<{
  meetings: ArchiveSearchResult[];
  totalCount: number;
  schoolYears: string[];
}> {
  // getAuthUser(), not the session — see the note in src/app/meetings/[id]/page.tsx.
  // A deleted user's JWT still looks signed-in, which would skip the
  // archive-mode gate below for the rest of the session's 45 days.
  const user = await getAuthUser();

  // Signed-in users see everything the archive offers them; the mode only
  // binds anonymous visitors.
  const mode = user ? "full" : await getPublicArchiveMode();
  if (mode === "hidden") {
    return { meetings: [], totalCount: 0, schoolYears: [] };
  }
  // PDF-only: dates and school years still filter the tiles, but a keyword
  // search is dropped — it matches agenda ITEM text, which is Portal content —
  // and every result is cut back to its tile.
  const pdfOnly = mode === "pdf";
  const effectiveFilters = pdfOnly ? { ...filters, search: undefined } : filters;
  // FREE: the released meeting keeps its full tile (see the archive page).
  const portalMeetingId = pdfOnly ? await getArchivePortalMeetingId() : null;

  const [result, schoolYears] = await Promise.all([
    getArchivedMeetings(effectiveFilters, user),
    getAvailableSchoolYears(),
  ]);

  return {
    meetings: pdfOnly
      ? result.meetings.map((m) => (m.id === portalMeetingId ? m : pdfOnlyArchiveResult(m)))
      : result.meetings,
    totalCount: result.totalCount,
    schoolYears,
  };
}
