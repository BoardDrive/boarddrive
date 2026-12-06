/**
 * Page-load answer for Draft Minutes: is this meeting handed over to Google,
 * and where would a fresh export go?
 *
 * Extracted from the minutes-google-doc route so the RSC page can resolve the
 * same facts before HTML ships — the client used to block the whole editor on
 * that GET (`googleDoc === undefined` → "Loading minutes…").
 *
 * Drive round-trips that only Disconnect needs (`changedInGoogle`,
 * `exporterCanEdit`) stay out of this path, same as the route's page-load GET.
 */
import { eq } from "drizzle-orm";
import { meetings, minutesGoogleDocs, users } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import type { MinutesGoogleDocExport } from "@/lib/minutes/google-doc-export";
import {
  NO_MEETING_FOLDER_TARGETS,
  type MinutesGoogleDocTargets,
} from "@/lib/minutes/google-doc-target";
import { loadMinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target-server";
import { fileIsVisibleTo } from "@/lib/google/drive";
import { getUserDriveAccessToken } from "@/lib/google/user-drive-token";

const TAG = "[minutes/google-doc-page-state]";

async function pickExportRow(db: TenantDatabase, meetingId: string, userId: string) {
  const rows = await db.query.minutesGoogleDocs.findMany({
    where: eq(minutesGoogleDocs.meetingId, meetingId),
  });
  if (rows.length === 0) return null;

  const byAge = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const district = byAge.find((r) => r.location === "district");
  const mine = byAge.find((r) => r.location === "personal" && r.userId === userId);
  return { row: district ?? mine ?? byAge[0]!, district, mine };
}

async function canViewerSee(
  row: { userId: string; driveFileId: string },
  reachableByConstruction: boolean,
  viewerEmail: string | null,
  tenantId: string | null
): Promise<boolean> {
  if (reachableByConstruction) return true;
  if (!viewerEmail) return false;
  try {
    const ownerToken = await getUserDriveAccessToken(row.userId, tenantId ?? undefined);
    if (!ownerToken) return false;
    return await fileIsVisibleTo(
      { kind: "userToken", accessToken: ownerToken },
      row.driveFileId,
      viewerEmail
    );
  } catch (err) {
    console.error(`${TAG} could not read sharing on ${row.driveFileId}:`, err);
    return false;
  }
}

async function findExport(
  db: TenantDatabase,
  meetingId: string,
  userId: string,
  viewerEmail: string | null,
  tenantId: string | null
): Promise<MinutesGoogleDocExport | null> {
  const picked = await pickExportRow(db, meetingId, userId);
  if (!picked) return null;
  const { row, district, mine } = picked;

  const exporter = await db.query.users.findFirst({
    where: eq(users.id, row.userId),
    columns: { name: true, email: true },
  });

  return {
    driveFileId: row.driveFileId,
    webViewLink: row.webViewLink,
    location: row.location === "district" ? "district" : "personal",
    createdAt: row.createdAt.toISOString(),
    exporterCanEdit: null,
    exportedByUserId: row.userId,
    exportedByName: exporter?.name || exporter?.email || null,
    viewable: await canViewerSee(row, row === district || row === mine, viewerEmail, tenantId),
  };
}

export interface MinutesGoogleDocPageState {
  export: MinutesGoogleDocExport | null;
  /** Where a fresh export may go, and which the dialog preselects. */
  targets: MinutesGoogleDocTargets;
}

/**
 * The meeting's export, as this viewer should see it — or null if there is
 * none. Exported for the route's POST (already-exported check).
 */
export async function findMinutesExportForViewer(
  db: TenantDatabase,
  meetingId: string,
  userId: string,
  viewerEmail: string | null,
  tenantId: string | null
): Promise<MinutesGoogleDocExport | null> {
  return findExport(db, meetingId, userId, viewerEmail, tenantId);
}

/**
 * Same answer the route's page-load GET returns. Failures become
 * `{ export: null, targets: NO_MEETING_FOLDER_TARGETS }` so the editable draft still
 * mounts — matching the client catch that used to live in MinutesEditorSwitch.
 */
export async function loadMinutesGoogleDocPageState(
  db: TenantDatabase,
  meetingId: string,
  userId: string,
  viewerEmail: string | null,
  tenantId: string | null
): Promise<MinutesGoogleDocPageState> {
  try {
    const [exported, meeting] = await Promise.all([
      findExport(db, meetingId, userId, viewerEmail, tenantId),
      db.query.meetings.findFirst({
        where: eq(meetings.id, meetingId),
        columns: { id: true, driveFolderId: true },
      }),
    ]);

    // A missing Google grant is no longer a dead end: choosing "my Drive"
    // runs the Picker, which sends them through the connect step first.
    const targets = meeting
      ? await loadMinutesGoogleDocTargets(tenantId, meeting.driveFolderId)
      : NO_MEETING_FOLDER_TARGETS;

    return { export: exported, targets };
  } catch (err) {
    console.error(`${TAG} lookup failed:`, err);
    return { export: null, targets: NO_MEETING_FOLDER_TARGETS };
  }
}

/** Re-export row picker for the route's `?changed=1` and DELETE paths. */
export { pickExportRow };
