import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import {
  uploadFile,
  deleteFile,
  downloadFile,
  getOrCreatePublicRecordFolder,
} from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, minutesFiles } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import { requireMeetingAccess, readJson } from "@/lib/api-helpers";
import { meetingAccessDenied } from "@/lib/db/queries";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import {
  readDrivePickerSource,
  readUploadSource,
  type DrivePickerBody,
} from "@/lib/upload-source";
import { getTenantId } from "@/lib/tenant";
import { isDriveFileInTenantScope } from "@/lib/google/drive-scope";
import { deleteStoredFile, headHostedFile } from "@/lib/storage/files";
import { fileApprovedMinutes, removeMinutesFileStorage } from "@/lib/minutes/approved-file";
import { parseIncomingMinutesKey } from "@/lib/storage/paths";
import { getFileWritesTo } from "@/lib/storage/writes-to";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import {
  hostedStorageUnavailableResponse,
  missingTenantResponse,
} from "@/lib/storage/tenant";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/meetings/[id]/minutes-file — list minutes files for a meeting
export async function GET(
  _request: NextRequest,
  { params }: RouteContext
) {
  const { id } = await params;

  const authResult = await requireAuth();
  if ("response" in authResult) return authResult.response;
  const db = await getTenantDb();
  const role = authResult.user.role;
  const isAdmin = role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN";

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // The download route applies this gate; the list did not, so a READER could
  // enumerate the minutes files of a DRAFT or REVIEW meeting by id — file names
  // embed the meeting date and title, and each row carries its Drive url and
  // storage key. Listing has to answer the same question as fetching.
  if (await meetingAccessDenied(meeting, authResult.user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const files = await db.query.minutesFiles.findMany({
    where: eq(minutesFiles.meetingId, id),
    orderBy: (mf, { desc }) => [desc(mf.createdAt)],
  });

  // Non-admins only see non-private files
  const visible = isAdmin ? files : files.filter((f) => !f.isPrivate);

  return NextResponse.json({ data: visible });
}

// POST /api/meetings/[id]/minutes-file — upload a minutes file
export async function POST(
  request: NextRequest,
  { params }: RouteContext
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const db = await getTenantDb();
  const { user, meeting } = access;

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  const writesTo = await getFileWritesTo(tenantId);
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    const bodyResult = await readJson<DrivePickerBody & {
      storageKey?: string;
      mimeType?: string;
      fileName?: string;
    }>(request);
    if ("response" in bodyResult) return bodyResult.response;
    const body = bodyResult.body;
    const storageKey = typeof body.storageKey === "string" ? body.storageKey.trim() : "";
    if (storageKey) {
      if (!(await tenantHostedStorageAvailable(tenantId))) return hostedStorageUnavailableResponse();
      let parsed;
      try {
        parsed = parseIncomingMinutesKey(storageKey, tenantId);
      } catch {
        return NextResponse.json({ error: "Hosted object key is outside this tenant" }, { status: 403 });
      }
      if (!parsed || parsed.meetingId !== id) {
        return NextResponse.json(
          { error: "Hosted object key does not match this meeting" },
          { status: 403 }
        );
      }
      const meta = await headHostedFile(tenantId, storageKey);
      // Defense in depth on top of the mint token's maximumSizeInBytes — the
      // same check the attachment ingest applies: an oversize object is
      // removed rather than recorded.
      if (meta.size > MAX_UPLOAD_BYTES) {
        try {
          await deleteStoredFile(
            { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey },
            tenantId
          );
        } catch (err) {
          console.error(
            `[/api/meetings/${id}/minutes-file] Failed to delete oversize hosted file (continuing):`,
            err
          );
        }
        return NextResponse.json(
          { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
          { status: 413 }
        );
      }
      const originalName = typeof body.fileName === "string" && body.fileName.trim()
        ? body.fileName.trim()
        : "minutes.pdf";
      const ext = originalName.includes(".")
        ? `.${originalName.split(".").pop()!.toLowerCase()}`
        : "";
      const mimeType =
        typeof body.mimeType === "string" && body.mimeType.trim()
          ? body.mimeType.trim()
          : "application/octet-stream";
      return fileAndRespond({
        db,
        tenantId,
        meeting,
        userId: user.id,
        source: { kind: "hosted", storageKey, size: meta.size, mimeType, ext },
      });
    }

    if (writesTo === "hosted") {
      return NextResponse.json(
        { error: "Drive picker is not available while files are stored in hosted storage." },
        { status: 400 }
      );
    }
    const source = await readDrivePickerSource(body, user.id);
    if ("response" in source) return source.response;
    return fileAndRespond({ db, tenantId, meeting, userId: user.id, source: { kind: "bytes", ...source } });
  }

  if (writesTo === "hosted") {
    // Client upload only. A multipart body would hit Vercel's ~4.5MB cap;
    // scanned signed minutes routinely exceed that. The minutes modal uploads
    // to Blob first, then POSTs JSON `{ storageKey, fileName, mimeType }`.
    return NextResponse.json(
      {
        error:
          "Hosted minutes must be uploaded with the client upload flow. Multipart upload is not supported for hosted storage.",
      },
      { status: 400 }
    );
  }

  const source = await readUploadSource(request, user.id);
  if ("response" in source) return source.response;
  return fileAndRespond({ db, tenantId, meeting, userId: user.id, source: { kind: "bytes", ...source } });
}

/**
 * Every POST branch ends here: the file replaces whatever approved minutes the
 * meeting already had — see approved-file.ts.
 */
async function fileAndRespond(opts: Parameters<typeof fileApprovedMinutes>[0]) {
  try {
    const record = await fileApprovedMinutes(opts);
    return NextResponse.json({ data: record });
  } catch (err) {
    console.error(`[/api/meetings/${opts.meeting.id}/minutes-file] Filing approved minutes failed:`, err);
    return NextResponse.json({ error: "Upload failed — check server logs" }, { status: 500 });
  }
}

// PATCH /api/meetings/[id]/minutes-file — toggle isPrivate on a minutes file
export async function PATCH(
  request: NextRequest,
  { params }: RouteContext
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const db = await getTenantDb();

  const bodyResult = await readJson<{ fileId: string; isPrivate: boolean }>(request);
  if ("response" in bodyResult) return bodyResult.response;
  const { fileId, isPrivate } = bodyResult.body;

  if (!fileId || typeof isPrivate !== "boolean") {
    return NextResponse.json({ error: "Missing fileId or isPrivate" }, { status: 400 });
  }

  const [updated] = await db
    .update(minutesFiles)
    .set({ isPrivate, updatedAt: new Date() })
    .where(and(eq(minutesFiles.id, fileId), eq(minutesFiles.meetingId, id)))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  const reconciled = await reconcilePublicRecordCopy(id, updated);

  return NextResponse.json({ data: reconciled });
}

/**
 * Keep a minutes file's Public Record copy in step with `isPrivate`.
 *
 * Hosted minutes have no Drive copy, so this is a no-op for those rows.
 * The Public Record folder is a single district-wide folder — a file marked
 * private (e.g. closed/executive session minutes) must never sit in it, so
 * flipping a file to private trashes its copy there; flipping it back to
 * public re-creates one. Idempotent and best-effort.
 */
async function reconcilePublicRecordCopy(
  meetingId: string,
  file: InferSelectModel<typeof minutesFiles>
): Promise<InferSelectModel<typeof minutesFiles>> {
  const db = await getTenantDb();
  try {
    const tenantId = await getTenantId();

    if (file.isPrivate && file.publicRecordDriveId) {
      const inScope =
        !!tenantId && (await isDriveFileInTenantScope(file.publicRecordDriveId, tenantId));
      if (inScope) {
        const cred = await credentialForTenant(tenantId);
        await deleteFile(cred, file.publicRecordDriveId);
      } else {
        console.warn(
          `[/api/meetings/${meetingId}/minutes-file] Refusing to trash Drive file ` +
            `${file.publicRecordDriveId}: not in a Shared Drive claimed by this tenant`
        );
      }
      const [cleared] = await db
        .update(minutesFiles)
        .set({ publicRecordDriveId: null })
        .where(eq(minutesFiles.id, file.id))
        .returning();
      return cleared ?? file;
    }

    if (!file.isPrivate && !file.publicRecordDriveId) {
      if (!file.driveFileId) {
        // Hosted minutes have no Drive original to copy from.
        return file;
      }
      const meeting = await db.query.meetings.findFirst({
        where: eq(meetings.id, meetingId),
        columns: { date: true },
      });
      if (!meeting) return file;

      const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      const buffer = await downloadFile(cred, file.driveFileId);
      const publicRecordFolderId = await getOrCreatePublicRecordFolder(
        cred,
        tenantId,
        meeting.date.slice(0, 4)
      );
      const publicRecordFile = await uploadFile(
        cred,
        file.fileName,
        file.mimeType,
        buffer,
        publicRecordFolderId
      );
      const [populated] = await db
        .update(minutesFiles)
        .set({ publicRecordDriveId: publicRecordFile.id })
        .where(eq(minutesFiles.id, file.id))
        .returning();
      return populated ?? file;
    }

    return file;
  } catch (err) {
    console.error(
      `[/api/meetings/${meetingId}/minutes-file] Public Record reconcile failed (non-fatal):`,
      err
    );
    return file;
  }
}

// DELETE /api/meetings/[id]/minutes-file — delete a minutes file
export async function DELETE(
  request: NextRequest,
  { params }: RouteContext
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const db = await getTenantDb();

  const bodyResult = await readJson<{ fileId: string }>(request);
  if ("response" in bodyResult) return bodyResult.response;
  const { fileId } = bodyResult.body;

  if (!fileId) {
    return NextResponse.json({ error: "Missing fileId" }, { status: 400 });
  }

  const file = await db.query.minutesFiles.findFirst({
    where: and(eq(minutesFiles.id, fileId), eq(minutesFiles.meetingId, id)),
  });

  if (!file) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  await removeMinutesFileStorage(file, await getTenantId(), `[/api/meetings/${id}/minutes-file]`);
  await db.delete(minutesFiles).where(eq(minutesFiles.id, fileId));

  return NextResponse.json({ data: { deleted: true } });
}
