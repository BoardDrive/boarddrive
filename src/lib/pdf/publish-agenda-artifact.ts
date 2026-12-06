/**
 * Saving the published agenda into the district's Drive.
 *
 * The record of what was actually posted (docs/published-agenda.md §1). Until
 * this existed, the agenda PDF was only ever streamed to whoever clicked the
 * button, so "what did we post on the 8th?" had no answer once the row changed.
 *
 * Three rules, all of them deliberate:
 *
 *  - **Public version only.** The board agenda carries private content, and a
 *    meeting's Drive folder is shared more widely than the board. Writing the
 *    board version here would put personnel items in front of anyone with
 *    folder access.
 *  - **Never throws.** Publishing is the caller's job; this is bookkeeping
 *    alongside it. A Drive outage must not stop a district posting its agenda,
 *    which is the same reasoning the folder rename in `publish/route.ts`
 *    already applies to itself.
 *  - **One file per meeting.** Republishing overwrites in place rather than
 *    leaving `Agenda (3).pdf` beside its siblings; Drive keeps the revision
 *    history that actually answers "what changed".
 *
 * A second copy is additionally written into the tenant-wide "Public Record"
 * folder (see PUBLIC_RECORD_FOLDER_NAME in drive.ts) — the district's flat
 * retention record of every agenda and approved minutes file, kept
 * independent of whatever happens to the per-meeting folder later. That copy
 * is best-effort on top of the meeting-folder copy: a failure writing it
 * must not be reported as a failure to publish, since the meeting-folder
 * artifact (the one covered by docs/published-agenda.md) already succeeded.
 */
import { getTenantSetting } from "@/lib/settings";
import { eq } from "drizzle-orm";
import { meetings, settings } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetingWithRelations } from "@/lib/db/queries";
import {
  credentialForTenant,
  PLATFORM_DRIVE,
  type DriveCredential,
} from "@/lib/google/drive-credential";
import {
  getOrCreatePublicRecordFolder,
  updateFileContent,
  uploadFile,
} from "@/lib/google/drive";
import { createBasicPublicAgenda } from "@/lib/pdf/toc-generator";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { agendaPdfFileName, buildAgendaModel } from "@/lib/pdf/agenda-model";
import { driveWritesEnabled } from "@/lib/storage/writes-to";

const TAG = "[publish-agenda-artifact]";

/**
 * Render the public agenda and save it into the meeting's Drive folder, plus
 * a second copy into the tenant-wide Public Record folder.
 *
 * Returns the Drive file id for each copy that was written, or null when
 * there was nothing to do (no Drive folder for this meeting) or the attempt
 * failed. The caller stores the ids; a null means the meeting simply has no
 * artifact, which is a supported state — plenty of districts run without
 * Drive configured.
 */
export async function savePublishedAgendaToDrive(
  meetingId: string,
  tenantId: string | null
): Promise<{ agendaDriveId: string | null; publicRecordAgendaDriveId: string | null }> {
  try {
    // Where the district writes TODAY, checked before anything is built.
    // `meeting.driveFolderId` below is a fact about the meeting's past — a
    // district that has since disconnected still has one on every meeting it
    // created back then, and this function would keep publishing PDFs into a
    // Drive they deliberately left. The artifact is regenerable on demand
    // (GET /api/meetings/[id]/agenda-pdf), so skipping it costs the archive
    // copy and nothing else: exactly what a district that never connected
    // Drive already gets.
    if (!(await driveWritesEnabled(tenantId))) {
      return { agendaDriveId: null, publicRecordAgendaDriveId: null };
    }

    // Thread the explicit tenantId through to the DB handle, matching the
    // credentialForTenant(tenantId) call below. The no-arg form relied on
    // ambient request headers, silently contradicting this function's
    // tenant-explicit signature if it were ever called from a workflow/cron
    // step (as its sibling helpers already are).
    const db = await getTenantDb(tenantId ?? undefined);

    const meeting = await db.query.meetings.findFirst({
      where: eq(meetings.id, meetingId),
      with: meetingWithRelations(),
    });
    // No folder means Drive is not configured for this district, or this
    // meeting predates it. Not an error, and not worth a log line on every
    // publish.
    if (!meeting?.driveFolderId) {
      return { agendaDriveId: null, publicRecordAgendaDriveId: null };
    }

    // Independent of each other, so read together: the Drive credential, the
    // district name (through the settings cache) and the logo.
    const [cred, districtName, logoBytes] = await Promise.all([
      tenantId ? credentialForTenant(tenantId) : PLATFORM_DRIVE,
      tenantId
        ? getTenantSetting("districtName", tenantId)
        : db.query.settings
            .findFirst({ where: eq(settings.key, "districtName") })
            .then((row) => row?.value ?? null),
      loadMeetingLogo(tenantId),
    ]);

    const { tocSections, meetingInfo } = buildAgendaModel(meeting, {
      districtName: districtName || "School District",
      boardVersion: false,
    });

    const pdfBytes = await createBasicPublicAgenda(tocSections, meetingInfo, logoBytes);
    const body = Buffer.from(pdfBytes);
    const fileName = agendaPdfFileName(meeting, false);

    // The public-record folder (two Drive lookups, or a create) does not
    // depend on the meeting-folder write, so it is resolved alongside it. Its
    // failure is captured rather than thrown: see the best-effort note below.
    const publicRecordFolder = getOrCreatePublicRecordFolder(cred, tenantId, meeting.date.slice(0, 4)).then(
      (id) => ({ id }),
      (err: unknown) => ({ err }),
    );

    // Update in place when we already have the file, so a republish leaves one
    // agenda in the folder rather than a pile of near-identical PDFs.
    const agendaDriveId = await writeOrReplace(
      cred,
      meeting.publishedAgendaDriveId,
      fileName,
      body,
      meeting.driveFolderId
    );

    // Best-effort second copy into the tenant-wide Public Record folder — see
    // the module comment above. Must not turn a successful meeting-folder
    // publish into a reported failure, so its own errors are swallowed here
    // rather than escaping to the outer catch.
    let publicRecordAgendaDriveId = meeting.publicRecordAgendaDriveId;
    try {
      const folder = await publicRecordFolder;
      if ("err" in folder) throw folder.err;
      publicRecordAgendaDriveId = await writeOrReplace(
        cred,
        meeting.publicRecordAgendaDriveId,
        fileName,
        body,
        folder.id
      );
    } catch (err) {
      console.error(`${TAG} could not save the public-record copy for ${meetingId}:`, err);
    }

    return { agendaDriveId, publicRecordAgendaDriveId };
  } catch (err) {
    console.error(`${TAG} could not save the agenda for ${meetingId}:`, err);
    return { agendaDriveId: null, publicRecordAgendaDriveId: null };
  }
}

/**
 * Update `existingId` in place if given; otherwise (or if the update fails
 * because the stored id went stale — deleted in Drive, or moved out of a
 * folder we can reach) upload a fresh file into `parentFolderId`.
 */
async function writeOrReplace(
  cred: DriveCredential,
  existingId: string | null,
  fileName: string,
  body: Buffer,
  parentFolderId: string
): Promise<string> {
  if (existingId) {
    try {
      await updateFileContent(cred, existingId, "application/pdf", body);
      return existingId;
    } catch (err) {
      console.error(`${TAG} update failed for ${existingId}, creating a new file:`, err);
    }
  }
  const created = await uploadFile(cred, fileName, "application/pdf", body, parentFolderId);
  return created.id;
}
