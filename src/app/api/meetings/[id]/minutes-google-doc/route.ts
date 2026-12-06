/**
 * GET/POST /api/meetings/[id]/minutes-google-doc
 *
 * Hand a meeting's minutes over to Google Docs, and tell the editor whether
 * that has already happened.
 *
 * Exporting is a ONE-WAY DOOR by design: after it, the Doc is the draft and
 * this app stops being the editor for that meeting. Nothing here writes to the
 * Doc afterwards, and there is no un-export — which is why POST returns any
 * existing row untouched rather than producing a second Doc. Two Docs for one
 * meeting is the exact failure the one-way door exists to prevent, and a
 * double-click on a slow upload is all it would take.
 *
 * The document itself is `buildMinutesModeDocx` over `buildMinutesDocxArgs` —
 * the same bytes the Print button downloads. Drive converts the .docx on
 * import (see `uploadAsGoogleDoc`), so what lands is a real Google Doc rather
 * than a .docx parked in a folder.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { minutesFinalized, minutesGoogleDocs, users } from "@/lib/db/schema";
import { type TenantDatabase } from "@/lib/db/tenant-db";
import { buildMinutesModeDocx } from "@/ee";
import { buildMinutesDocxArgs, minutesDocxFileName } from "@/lib/minutes/docx-args";
import type {
  MinutesGoogleDocExport,
} from "@/lib/minutes/google-doc-export";
import { minutesExportAuth } from "@/lib/minutes/exported-doc";
import {
  uploadAsGoogleDoc,
  trashUploadedFile,
  fileAccessRoleFor,
  getFileModifiedTime,
} from "@/lib/google/drive";
import { findMinutesGoogleDocRow } from "@/lib/minutes/exported-doc";
import {
  loadMinutesGoogleDocPageState,
  pickExportRow,
  findMinutesExportForViewer,
} from "@/lib/minutes/google-doc-page-state";
import { parseMinutesGoogleDocTargetRequest } from "@/lib/minutes/google-doc-target";
import {
  resolveMinutesExportTarget,
  shareMinutesExport,
  type MinutesExportSharing,
} from "@/lib/minutes/google-doc-target-server";
import { freeExportDenial } from "@/lib/plan-limits";

const TAG = "[/api/meetings/[id]/minutes-google-doc]";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * The meeting's export, as this viewer should see it — or null if there is
 * none. Thin wrapper over the shared page-state helper so POST keeps the same
 * call site.
 */
async function findExport(
  db: TenantDatabase,
  meetingId: string,
  userId: string,
  viewerEmail: string | null,
  tenantId: string | null
): Promise<MinutesGoogleDocExport | null> {
  return findMinutesExportForViewer(db, meetingId, userId, viewerEmail, tenantId);
}

/**
 * Has the Doc been edited since we made it?
 *
 * Only disconnect cares, and only to decide how hard to ask — so a failure
 * answers `null` ("cannot tell") rather than throwing, and the dialog treats
 * that as "assume it changed". The comparison is against `createdAt` with a
 * few seconds of slack: Drive stamps `modifiedTime` at the end of its own
 * import, which lands a moment AFTER the row is written, and without the
 * slack every fresh export would claim to have been edited already.
 */
const IMPORT_SETTLE_MS = 30_000;

async function changedSinceExport(
  row: { userId: string; location: string; driveFileId: string; createdAt: Date },
  tenantId: string | null
): Promise<boolean | null> {
  try {
    const auth = await minutesExportAuth(row, tenantId);
    if (!auth) return null;
    const modified = await getFileModifiedTime(auth, row.driveFileId);
    if (!modified) return null;
    return new Date(modified).getTime() > row.createdAt.getTime() + IMPORT_SETTLE_MS;
  } catch (err) {
    console.error(`${TAG} could not read modifiedTime for ${row.driveFileId}:`, err);
    return null;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);

  // `?changed=1` — the Disconnect dialog's question, asked when it opens
  // rather than on every page load (see findExport). Same row selection, so
  // it answers about the Doc the dialog is showing.
  if (request.nextUrl.searchParams.get("changed") === "1") {
    try {
      const picked = await pickExportRow(db, id, result.user.id);
      if (!picked) return NextResponse.json({ error: "Not exported" }, { status: 404 });
      return NextResponse.json({ changedInGoogle: await changedSinceExport(picked.row, tenantId) });
    } catch (err) {
      console.error(`${TAG} changed lookup failed:`, err);
      return NextResponse.json({ error: "Could not read the export" }, { status: 500 });
    }
  }

  const state = await loadMinutesGoogleDocPageState(
    db,
    id,
    result.user.id,
    result.user.email ?? null,
    tenantId
  );
  return NextResponse.json({ export: state.export, targets: state.targets });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  // "Save to": the meeting folder, or a folder in the exporter's own Drive.
  // No body is the choice from before it existed — see resolveMinutesExportTarget.
  const rawBody = await request.json().catch(() => null);
  const targetRequest = parseMinutesGoogleDocTargetRequest(rawBody);
  if (targetRequest && "error" in targetRequest) {
    return NextResponse.json({ error: targetRequest.error }, { status: 400 });
  }

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);
  const userId = result.user.id;
  const userEmail = result.user.email ?? null;

  // Already handed over — hand back what exists. Never a second Doc, and note
  // that this refuses on ANY row, including a colleague's personal export that
  // this caller cannot even open: one meeting, one hand-over.
  const existing = await findExport(db, id, userId, userEmail, tenantId).catch((err) => {
    console.error(`${TAG} lookup failed:`, err);
    return null;
  });
  if (existing) {
    return NextResponse.json({ export: existing, created: false });
  }

  const finalized = await db.query.minutesFinalized.findFirst({
    where: eq(minutesFinalized.meetingId, id),
    columns: { id: true },
  });
  if (finalized) {
    return NextResponse.json(
      { error: "These minutes have already been finalized in BoardDrive." },
      { status: 409 }
    );
  }

  const meetingResult = await findMeeting(db, id, { id: true, driveFolderId: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const args = await buildMinutesDocxArgs(db, id, tenantId);
  if (!args) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // FREE: exports only for the released meeting (or one already out of DRAFT).
  const exportDenial = await freeExportDenial(db, id);
  if (exportDenial) return exportDenial;

  // The Doc's title. `minutesDocxFileName` is the download's filename and
  // stays the single source for it — a Google Doc just has no extension to
  // carry, and ".docx" in the title of a native Doc is a lie about the file.
  const docName = minutesDocxFileName(args.meetingDate).replace(/\.docx$/i, "");

  // The meeting's folder in the district's Shared Drive, or a folder in the
  // exporter's own Drive (their own token). A personal export is the reason
  // `location` exists: a file created under `drive.file` is invisible to every
  // other user's session until it is shared — which happens below.
  const resolved = await resolveMinutesExportTarget({
    request: targetRequest,
    tenantId,
    userId,
    driveFolderId: meeting.driveFolderId,
    noAccountError: "Connect your Google account to export these minutes to Google Docs.",
  });
  if ("response" in resolved) return resolved.response;
  const { auth, location, parentFolderId } = resolved.target;

  let uploaded;
  try {
    const buffer = await buildMinutesModeDocx(args);
    uploaded = await uploadAsGoogleDoc(auth, docName, DOCX_MIME, buffer, parentFolderId);
  } catch (err) {
    console.error(`${TAG} upload to ${location} Drive failed:`, err);
    return NextResponse.json(
      { error: "Google Drive refused the upload. Try again in a moment." },
      { status: 502 }
    );
  }

  try {
    await db
      .insert(minutesGoogleDocs)
      .values({
        meetingId: id,
        userId,
        location,
        driveFileId: uploaded.id,
        webViewLink: uploaded.webViewLink,
      })
      .onConflictDoUpdate({
        // Two clicks a second apart both get past the read above; the unique
        // index is what actually decides, and the second write settles on the
        // row rather than 500ing at a reader who now has a Doc.
        target: [
          minutesGoogleDocs.meetingId,
          minutesGoogleDocs.userId,
          minutesGoogleDocs.location,
        ],
        set: {
          driveFileId: uploaded.id,
          webViewLink: uploaded.webViewLink,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    // The Doc exists but we could not write it down, and a Doc the app has
    // forgotten is the duplicate waiting to happen: the next load finds no row,
    // offers the export again, and makes a second one. So undo the upload
    // instead of reporting a success we cannot reproduce. Failing here leaves
    // the district exactly where it started, which is recoverable; a pair of
    // Docs with no way to tell which is the record is not.
    console.error(`${TAG} recording the export failed:`, err);
    try {
      await trashUploadedFile(auth, uploaded.id);
    } catch (cleanupErr) {
      // Both halves failed. The Doc is orphaned in Drive and a re-export will
      // make another — say so loudly, because this is the one path that can
      // leave two.
      console.error(
        `${TAG} could not remove the orphaned Doc ${uploaded.id} after a failed record:`,
        cleanupErr
      );
    }
    return NextResponse.json(
      { error: "The export could not be saved. Nothing was changed — please try again." },
      { status: 500 }
    );
  }

  // A Doc in the exporter's own Drive is theirs to file and move — and, until
  // shared, nobody else's to open. The draft here is now read-only for the
  // whole meeting, so colleagues get edit access and the district's Drive
  // account read access (see shareMinutesExport). Never fails the export.
  const sharing: MinutesExportSharing | undefined =
    auth.kind === "userToken"
      ? await shareMinutesExport({
          db,
          accessToken: auth.accessToken,
          fileId: uploaded.id,
          exporterId: userId,
          tenantId,
          tag: TAG,
        })
      : undefined;

  const exporter = await db.query.users
    .findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
    .catch(() => null);

  // Can the person who just walked through the one-way door actually type in
  // the room on the other side?
  //
  // Only asked for a district export: a personal one lands in the exporter's
  // own My Drive, where they are the owner. A Shared Drive Doc inherits its
  // access from drive membership instead, so a member with the Viewer role gets
  // a read-only copy of the file this app just made on their behalf — and with
  // the draft here now read-only too, they cannot edit the minutes anywhere.
  //
  // Advisory only, and deliberately so. It runs after the row is written, never
  // blocks the export, and reports a problem ONLY when Drive names them with a
  // role that cannot write. Access that is simply not visible from here comes
  // back "unknown" and says nothing, because a false alarm on every export
  // would be worse than the case it is trying to catch.
  let exporterCanEdit: boolean | null = null;
  if (location === "district" && userEmail) {
    try {
      const role = await fileAccessRoleFor(auth, uploaded.id, userEmail);
      if (role !== "unknown") exporterCanEdit = role === "editor";
    } catch (err) {
      console.error(`${TAG} could not read permissions on ${uploaded.id}:`, err);
    }
  }

  return NextResponse.json({
    export: {
      driveFileId: uploaded.id,
      webViewLink: uploaded.webViewLink,
      location,
      createdAt: new Date().toISOString(),
      // Just made it; nothing can have touched it yet.
      changedInGoogle: false,
      exportedByUserId: userId,
      exportedByName: exporter?.name || exporter?.email || null,
      viewable: true,
      exporterCanEdit,
      sharing,
    } satisfies MinutesGoogleDocExport,
    created: true,
  });
}

/**
 * DELETE — stop pointing at the Google Doc and unlock the draft again.
 *
 * Deliberately NOT an undo, and the UI says so before it gets here: the Doc
 * keeps every word typed into it and stays exactly where it is, while the
 * draft reverts to the state it was exported in. Nothing in Drive is touched.
 * By the time anyone disconnects, that file may be what the board approved —
 * deleting it to tidy up our own bookkeeping would be the worst thing this
 * route could do.
 *
 * It exists because the alternative was worse. Export is one click and cannot
 * be undone, so an accidental one locked a meeting's minutes out of the app
 * permanently and the only way back was a hand-written DELETE against a
 * district's production database.
 *
 * Every row for the meeting goes, not just the caller's: the lock is a
 * property of the meeting, so lifting it has to be too, or a colleague's
 * personal export would silently keep the page frozen with nothing on screen
 * to explain why.
 *
 * `?deleteDoc=1` additionally trashes the Doc itself, after the disconnect
 * above has already succeeded. This is safe precisely because "Mark as
 * approved" and "Add to agenda for approval" both write an independent PDF
 * SNAPSHOT rather than keeping a live reference to the Doc — nothing
 * downstream depends on it surviving, so there is no "referenced elsewhere"
 * case to block. Only the meeting's RECORD row is targeted (district first,
 * else the oldest personal export — the same row `findMinutesGoogleDocRow`
 * treats as "the" Doc); a colleague's separate personal export, if any, is
 * merely unlinked, not deleted, since this caller may have no access to it.
 * A failed Drive delete must never undo the disconnect — the row removal
 * already happened and is the thing that unlocks the draft.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN", "SUPERUSER");
  if ("response" in result) return result.response;

  const { id } = await params;
  const db = await getTenantDb();
  const tenantId = await getTenantId().catch(() => null);
  const wantsDocDeleted = new URL(request.url).searchParams.get("deleteDoc") === "1";

  const rows = await db.query.minutesGoogleDocs.findMany({
    where: eq(minutesGoogleDocs.meetingId, id),
    columns: { driveFileId: true, location: true, userId: true },
  });
  if (rows.length === 0) {
    return NextResponse.json(
      { error: "These minutes are not connected to a Google Doc." },
      { status: 404 }
    );
  }

  // Resolved BEFORE the row is deleted — it is what tells the record row from
  // a colleague's separate personal export, and once the rows are gone there
  // is nothing left to ask.
  const recordRow = wantsDocDeleted ? await findMinutesGoogleDocRow(db, id) : null;

  await db.delete(minutesGoogleDocs).where(eq(minutesGoogleDocs.meetingId, id));

  // The row is the only record that the hand-over happened, and it is gone —
  // so the log line is the trail. Worth having when someone asks later why a
  // meeting that was in Google is editable again.
  console.log(
    `${TAG} disconnected meeting ${id} from ${rows
      .map((r) => `${r.location}:${r.driveFileId}`)
      .join(", ")} by user ${result.user.id}`
  );

  let docDeleteError: string | null = null;
  if (wantsDocDeleted && recordRow) {
    try {
      const auth = await minutesExportAuth(recordRow, tenantId);
      if (!auth) throw new Error("no usable Google credential for this row");
      await trashUploadedFile(auth, recordRow.driveFileId);
    } catch (err) {
      console.error(
        `${TAG} disconnected meeting ${id} but could not delete Doc ${recordRow.driveFileId}:`,
        err
      );
      docDeleteError =
        "Disconnected, but the Doc could not be deleted — you can remove it manually from Drive.";
    }
  }

  return NextResponse.json({ export: null, docDeleteError });
}
