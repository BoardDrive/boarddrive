import {
  getArchivedMeetings,
  getAvailableSchoolYears,
  getArchivePortalMeetingId,
  getPublicArchiveMode,
  pdfOnlyArchiveResult,
  type ArchiveSearchResult,
} from "@/lib/db/queries";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantSetting } from "@/lib/settings";
import { getTenantId } from "@/lib/tenant";
import { loadCallPhone } from "@/lib/call-phone";
import { publicVideoLink } from "@/lib/video-link";
import { getTenantContext } from "@/lib/tenant";
import { runWithTenantContext } from "@/lib/tenant-scope";
import ArchiveClient from "./archive-client";
import { runArchiveSearch } from "./search-archive";
import type { ArchiveFilters } from "@/lib/db/queries";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function ArchivePage() {
  // The search action is defined here so it closes over this district. Next
  // encrypts what an inline server action closes over, so the visitor cannot
  // name another one. Without it a signed-out visitor's search posts arrive
  // with no district at all (no proxy headers, no session) and were refused.
  const tenantContext = await getTenantContext();
  async function searchArchive(filters: ArchiveFilters) {
    "use server";
    return runWithTenantContext(tenantContext, () => runArchiveSearch(filters));
  }

  // getAuthUser(), not the session — see the note in src/app/meetings/[id]/page.tsx.
  // A deleted user's JWT still looks signed-in, which would skip the
  // archive-mode gate below for the rest of the session's 45 days.
  // The district switch and tenant id don't depend on the caller, so they are
  // read alongside it rather than after.
  const [user, archiveMode, tenantId] = await Promise.all([
    getAuthUser(),
    getPublicArchiveMode(),
    getTenantId(),
  ]);
  // The mode only binds anonymous visitors; a signed-in user sees the archive.
  const mode = user ? "full" : archiveMode;
  if (mode === "hidden") {
    return <ArchiveClient initialMeetings={[]} initialTotalCount={0} initialSchoolYears={[]} hiddenFromPublic searchArchive={searchArchive} />;
  }
  const pdfOnly = mode === "pdf";
  // FREE: the released meeting keeps its full tile when the district chose the
  // full portal. Null on every other plan.
  const portalMeetingId = pdfOnly ? await getArchivePortalMeetingId() : null;
  const view = (m: ArchiveSearchResult) =>
    pdfOnly && m.id !== portalMeetingId ? pdfOnlyArchiveResult(m) : m;

  // Read here rather than from /api/config/public: that route is behind
  // requireAuth(), and the visitors this link is for are not signed in.
  const [{ meetings, totalCount }, schoolYears, videoRecordingLink, callPhone] = await Promise.all([
    getArchivedMeetings({ limit: 10 }, user),
    getAvailableSchoolYears(),
    tenantId ? getTenantSetting("videoRecordingLink", tenantId) : null,
    loadCallPhone(user),
  ]);

  return (
    <ArchiveClient
      initialMeetings={meetings.map(view)}
      initialTotalCount={totalCount}
      initialSchoolYears={schoolYears}
      videoLink={publicVideoLink(videoRecordingLink)}
      callPhone={callPhone}
      pdfOnly={pdfOnly}
      searchArchive={searchArchive}
      portalMeetingId={portalMeetingId}
    />
  );
}
