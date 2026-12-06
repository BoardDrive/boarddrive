/**
 * The server half of "Save to" for minutes exports (`google-doc-target.ts`):
 * turn the dialog's choice into a Drive identity and a parent folder, and —
 * for the one-way export — share a Doc that landed in someone's own Drive with
 * the people and the account that still need to reach it.
 *
 * Shared by both export routes so the one-way "Open in Google Docs" and the
 * "Copy to Google Docs" snapshot cannot disagree about where a Doc may go.
 */
import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import {
  checkUserFolderForUpload,
  grantFileAccessAsUser,
  type DriveUploadAuth,
} from "@/lib/google/drive";
import {
  credentialForTenant,
  driveCredentialAvailable,
  driveShareGranteeFor,
} from "@/lib/google/drive-credential";
import { getUserDriveAccessToken } from "@/lib/google/user-drive-token";
import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import { getTenantSetting } from "@/lib/settings";
import { driveWritesEnabled } from "@/lib/storage/writes-to";
import {
  MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY,
  minutesGoogleDocTargetFrom,
  type MinutesGoogleDocTargetRequest,
  type MinutesGoogleDocTargets,
} from "./google-doc-target";

/**
 * Does the district write its files into Drive TODAY, and does this meeting
 * have a folder to put one in? Both have to hold: a folder id on the meeting
 * only records where its files went in the past (CLAUDE.md's footgun list).
 */
export async function meetingFolderAvailable(
  tenantId: string | null,
  driveFolderId: string | null
): Promise<boolean> {
  if (!tenantId || !driveFolderId) return false;
  return driveWritesEnabled(tenantId);
}

/** What the export dialog may offer for this meeting. */
export async function loadMinutesGoogleDocTargets(
  tenantId: string | null,
  driveFolderId: string | null
): Promise<MinutesGoogleDocTargets> {
  const meetingFolder = await meetingFolderAvailable(tenantId, driveFolderId);
  if (!meetingFolder || !tenantId) return { meetingFolder: false, preferred: "my-drive" };
  const stored = await getTenantSetting(MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY, tenantId).catch(
    () => null
  );
  return { meetingFolder: true, preferred: minutesGoogleDocTargetFrom(stored) };
}

export interface ResolvedMinutesExportTarget {
  auth: DriveUploadAuth;
  location: "district" | "personal";
  /** Undefined → the person's My Drive root. */
  parentFolderId?: string;
}

/**
 * Resolve where an export goes, or the response that refuses it.
 *
 * `request` null is the behaviour from before the choice existed — the
 * meeting folder when there is one, else My Drive root — so an older client
 * mid-deploy keeps working.
 */
export async function resolveMinutesExportTarget({
  request,
  tenantId,
  userId,
  driveFolderId,
  noAccountError,
}: {
  request: MinutesGoogleDocTargetRequest | null;
  tenantId: string | null;
  userId: string;
  driveFolderId: string | null;
  /** The route's own wording for "connect Google first". */
  noAccountError: string;
}): Promise<{ target: ResolvedMinutesExportTarget } | { response: NextResponse }> {
  const folderOk = await meetingFolderAvailable(tenantId, driveFolderId);
  const wanted = request?.target ?? (folderOk ? "meeting-folder" : "my-drive");

  if (wanted === "meeting-folder") {
    if (!folderOk) {
      return {
        response: NextResponse.json(
          {
            error:
              "This meeting has no folder in the district's Google Drive. Choose a folder in your own Drive instead.",
            code: "meeting-folder-unavailable",
          },
          { status: 409 }
        ),
      };
    }
    return {
      target: {
        auth: { kind: "credential", cred: await credentialForTenant(tenantId!) },
        location: "district",
        parentFolderId: driveFolderId!,
      },
    };
  }

  const accessToken = await getUserDriveAccessToken(userId, tenantId ?? undefined);
  if (!accessToken) {
    return {
      response: NextResponse.json(
        { error: noAccountError, code: "no-google-account" },
        { status: 409 }
      ),
    };
  }

  const folderId = request?.folderId;
  if (folderId) {
    const check = await checkUserFolderForUpload(accessToken, folderId);
    if (!check.ok) {
      const error =
        check.reason === "read-only"
          ? "You can't add files to that folder. Choose a different one."
          : check.reason === "not-folder"
            ? "That isn't a folder. Choose a folder in your Google Drive."
            : "That folder can't be reached any more. Choose it again.";
      return {
        response: NextResponse.json({ error, code: "folder-unavailable" }, { status: 409 }),
      };
    }
  }

  return {
    target: { auth: { kind: "userToken", accessToken }, location: "personal", parentFolderId: folderId },
  };
}

/** What sharing a personal export managed — shown once, after the export. */
export interface MinutesExportSharing {
  /** Colleagues given edit access. */
  sharedWith: string[];
  /** Colleagues the share failed for — they have to be added from Google. */
  failed: string[];
  /**
   * Could the district's service account be given read access? `null` when
   * the deployment has no district Drive identity to share with at all.
   */
  districtAccess: boolean | null;
}

/**
 * Share a one-way export that landed in the exporter's own Drive.
 *
 * Two audiences, two reasons:
 *
 *  - The district's other superusers, as editors. The draft in BoardDrive is
 *    read-only for the whole meeting once it is exported, so a colleague who
 *    could not open the Doc would have no way to work on the minutes at all.
 *  - The district's Drive service account, as a reader. Quality Review and
 *    the approval snapshot read the Doc back; without this they depend on the
 *    exporter's own Google sign-in staying alive (`minutesExportAuth` falls
 *    back to this account when it does not).
 *
 * Never fails the export. A Workspace that refuses sharing outside the domain
 * (the service account's address usually is) is reported back so the
 * dialog can say so, not thrown.
 */
export async function shareMinutesExport({
  db,
  accessToken,
  fileId,
  exporterId,
  tenantId,
  tag,
}: {
  db: TenantDatabase;
  accessToken: string;
  fileId: string;
  exporterId: string;
  tenantId: string | null;
  tag: string;
}): Promise<MinutesExportSharing> {
  const result: MinutesExportSharing = { sharedWith: [], failed: [], districtAccess: null };

  const colleagues = await db
    .select({ email: users.email })
    .from(users)
    // The platform admin's shadow row is a SUPERUSER with an `.invalid`
    // address that can never be a Google account; it is not a colleague.
    .where(
      and(
        eq(users.role, "SUPERUSER"),
        ne(users.id, exporterId),
        ne(users.id, PLATFORM_ADMIN_USER_ID)
      )
    )
    .catch((err) => {
      console.error(`${tag} could not list superusers to share ${fileId} with:`, err);
      return [] as { email: string }[];
    });

  for (const { email } of colleagues) {
    if (!email) continue;
    try {
      await grantFileAccessAsUser(accessToken, fileId, email, "writer");
      result.sharedWith.push(email);
    } catch (err) {
      console.error(`${tag} could not share ${fileId} with a colleague:`, err);
      result.failed.push(email);
    }
  }

  if (tenantId && (await driveCredentialAvailable(tenantId).catch(() => false))) {
    try {
      const grantee = await driveShareGranteeFor(tenantId);
      await grantFileAccessAsUser(accessToken, fileId, grantee.email, "reader", grantee.type);
      result.districtAccess = true;
    } catch (err) {
      console.error(`${tag} could not share ${fileId} with the district's Drive account:`, err);
      result.districtAccess = false;
    }
  }

  return result;
}
