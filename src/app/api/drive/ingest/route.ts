/**
 * POST /api/drive/ingest
 *
 * Second half of the direct-to-Drive upload flow (see
 * /api/drive/upload-session): the browser has already PUT the bytes straight
 * to Google, and now hands us the resulting Drive file id. We verify the file
 * actually lives in the meeting's draft folder, download it via the service
 * account, and run the shared attachment pipeline (normalize → extractability
 * → AI description → attachments row → summary workflow).
 *
 * DELETE removes an uploaded-but-not-ingested file — the cleanup path when
 * the user cancels the non-extractable confirmation dialog.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import {
  getFileParents,
  getFileMetadata,
  downloadFile,
  deleteFile,
  warmDriveClient,
} from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { getTenantDb } from "@/lib/db/tenant-db";
import { warmNameDetector } from "@/lib/privacy/names";
import { storedMimeType } from "@/lib/attachments/content-type";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { matchingInlineBytes } from "@/lib/attachments/inline-bytes";
import { validateAttachmentTarget } from "@/lib/attachments/validate-target";
import { ingestAttachment } from "@/lib/attachments/ingest";
import { readsFile, resolveFileAiParts, wantsAnalysis } from "@/lib/attachments/file-ai-parts";
import { ingestAttachmentBasic } from "@/lib/attachments/ingest-basic";
import { resolveAiConsent } from "@/lib/attachments/resolve-consent";
import { parseIncomingAttachmentKey } from "@/lib/storage/paths";
import { getFileBuffer, headHostedFile, deleteStoredFile } from "@/lib/storage/files";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { driveWritesEnabled } from "@/lib/storage/writes-to";
import { driveFileInUse } from "@/lib/storage/drive-file-in-use";
import { hostedKeyInUse } from "@/lib/storage/hosted-key-in-use";
import { PhaseTimer, recordWarmUp } from "@/lib/phase-timer";
import { warmFileDescription, warmTextExtractor } from "@/ee";
import { redactPii } from "@/lib/privacy/redact";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const timer = new PhaseTimer("[/api/drive/ingest]");
  const response = await handlePost(request, timer);
  timer.log(String(response.status));
  return response;
}

async function handlePost(request: NextRequest, timer: PhaseTimer): Promise<NextResponse> {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // May this district upload at all? driveUploadsEnabled is pro:false in the
  // registry — the district's own off switch, not a plan check. The DELETE
  // handler below stays ungated on purpose: turning uploads off must not
  // strand a file that was already pushed to Drive.
  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  // Second: which pipeline processes the bytes. The AI pipeline runs when the
  // district has any of the three file AI switches on — description and
  // renaming (every plan) or the background summary (Pro) — each the district's
  // own toggle with the master AI switch folded in by featureEnabled.
  // ingestAttachmentBasic imports nothing from @/ee — see
  // src/lib/attachments/ingest-basic.ts.
  const fileAi = await resolveFileAiParts();
  const aiIngest = readsFile(fileAi);
  const { summary } = fileAi;

  const { body, inlineFile } = await readIngestRequest(request);

  const driveFileId = typeof body?.driveFileId === "string" ? body.driveFileId.trim() : "";
  const storageKey = typeof body?.storageKey === "string" ? body.storageKey.trim() : "";
  const fileName = typeof body?.fileName === "string" ? body.fileName.trim() : "";
  // Decided by the file name, not the client's declaration: this value is later
  // served back as Content-Type from the app's own origin (content-type.ts).
  const mimeType = storedMimeType(
    fileName,
    typeof body?.mimeType === "string" ? body.mimeType : null
  );
  const meetingId = body?.meetingId;
  const sectionId = body?.sectionId;
  const itemId = body?.itemId;
  const confirmNonExtractable = body?.confirmNonExtractable === true;
  const requestedConsent = body?.aiConsent === true;
  const requestedPrivate = body?.isPrivate === true;
  const declinedDescription =
    typeof body?.declinedDescription === "string" ? body.declinedDescription : undefined;

  if ((!driveFileId && !storageKey) || !fileName || !meetingId || !sectionId || !itemId) {
    return NextResponse.json(
      { error: "Missing required fields: driveFileId or storageKey, plus fileName, meetingId, sectionId, itemId" },
      { status: 400 }
    );
  }
  if (driveFileId && storageKey) {
    return NextResponse.json(
      { error: "Provide driveFileId or storageKey, not both" },
      { status: 400 }
    );
  }

  const target = await validateAttachmentTarget(result.user, meetingId, sectionId, itemId);
  if ("response" in target) return target.response;
  const { meeting, section, item } = target;
  timer.lap("auth+validate");

  try {
    const tenantId = await getTenantId();
    const actor = {
      id: result.user.id,
      label: result.user.email ?? result.user.name ?? result.user.id,
    };

    let buffer: Buffer;
    let placement: Parameters<typeof ingestAttachment>[0]["placement"];
    let cred: Awaited<ReturnType<typeof credentialForTenant>> | undefined;

    if (storageKey) {
      if (!tenantId) return missingTenantResponse();
      const parsed = parseIncomingAttachmentKey(storageKey, tenantId);
      if (
        !parsed ||
        parsed.meetingId !== meetingId ||
        parsed.sectionId !== sectionId ||
        parsed.itemId !== itemId
      ) {
        return NextResponse.json(
          { error: "Hosted object key does not match this agenda item" },
          { status: 403 }
        );
      }
      const meta = await headHostedFile(tenantId, storageKey);
      if (meta.size > MAX_UPLOAD_BYTES) {
        try {
          await deleteStoredFile(
            { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey },
            tenantId
          );
        } catch (err) {
          console.error("[/api/drive/ingest] Failed to delete oversize hosted file (continuing):", err);
        }
        return NextResponse.json(
          { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
          { status: 413 }
        );
      }
      timer.lap("hosted-head");
      // With no AI reading the file, only a PDF's page-rotation fix needs the
      // bytes. Anything else is already where it belongs; fetching it back
      // from storage just made the upload wait.
      if (!aiIngest && mimeType !== "application/pdf") {
        buffer = Buffer.alloc(0);
      } else {
        buffer = await getFileBuffer(
          { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey },
          tenantId
        );
        timer.lap("download");
      }
      placement = {
        kind: "hosted",
        provider: DEFAULT_STORAGE_PROVIDER,
        key: storageKey,
      };
    } else {
      cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      if (!meeting.driveFolderId) {
        return NextResponse.json(
          { error: "Meeting has no Drive folder — create a new upload session" },
          { status: 400 }
        );
      }
      timer.lap("drive-cred");
      // One metadata read answers the folder check, the size limit and the
      // link the attachment row stores. A failed read is treated like a file
      // outside the folder, as the separate parents lookup used to be.
      const metadata = await getFileMetadata(cred, driveFileId).catch(() => null);
      if (!metadata?.parents?.includes(meeting.driveFolderId)) {
        return NextResponse.json(
          { error: "File is not in this meeting's Drive folder" },
          { status: 403 }
        );
      }
      timer.lap("drive-meta");
      const driveSize = parseInt(metadata.size || "0", 10);
      if (driveSize > MAX_UPLOAD_BYTES) {
        try {
          await deleteFile(cred, driveFileId);
        } catch (err) {
          console.error("[/api/drive/ingest] Failed to delete oversize file (continuing):", err);
        }
        return NextResponse.json(
          { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
          { status: 413 }
        );
      }
      // A small file may arrive inline, sent by the browser alongside its
      // direct upload to Drive. It is used only when it matches, byte for
      // byte, the file the folder check just approved: Drive's MD5 for that
      // file id is the claim being checked, and it came back with the metadata
      // at no extra cost. Anything else — no checksum, a mismatch, too large —
      // falls back to the download, so an inline body can never make the
      // pipeline describe bytes other than the ones stored.
      const inline = await matchingInlineBytes(inlineFile, metadata.md5Checksum, driveSize);
      if (inline) {
        buffer = inline;
        timer.lap("inline-bytes");
      } else {
        buffer = await downloadFile(cred, driveFileId);
        timer.lap("download");
      }
      placement = {
        kind: "existing",
        driveFileId,
        webViewLink: metadata.webViewLink ?? undefined,
      };
    }

    if (!aiIngest) {
      const basic = await ingestAttachmentBasic({
        buffer,
        fileName,
        mimeType,
        meeting,
        section,
        item,
        isPrivate: requestedPrivate,
        actor,
        placement,
        logTag: "[/api/drive/ingest]",
        cred,
      });
      timer.lap("ingest-basic");
      return NextResponse.json({ data: basic.attachment }, { status: 201 });
    }

    // Deliberately after the basic branch above: with AI file descriptions off
    // there is nothing to consent to, and resolveAiConsent can write a
    // consent_override disclosure row for processing that will never happen. The bytes are already in Drive from the resumable session either
    // way, so resolving here rather than earlier costs nothing.
    const consent = await resolveAiConsent(result.user, {
      section,
      item,
      meetingId,
      requestedConsent,
      requestedPrivate,
      declinedDescription,
    });
    if ("response" in consent) return consent.response;
    timer.lap("consent");

    const ingest = await ingestAttachment({
      buffer,
      fileName,
      mimeType,
      meeting,
      section,
      item,
      confirmNonExtractable,
      aiConsent: consent.aiConsent,
      summary,
      describe: fileAi.describe,
      rename: fileAi.rename,
      privacy: fileAi.privacy,
      isPrivate: consent.isPrivate,
      declinedDescription: consent.declinedDescription,
      actor: {
        id: result.user.id,
        label: result.user.email ?? result.user.name ?? result.user.id,
      },
      placement,
      logTag: "[/api/drive/ingest]",
      cred,
      timer,
    });

    if (ingest.status === "non-extractable") {
      // Leave the file in Drive — the confirm retry re-POSTs with the same
      // driveFileId and confirmNonExtractable=true, so the bytes aren't
      // uploaded twice. The cancel path calls DELETE below to clean up.
      return NextResponse.json(
        { error: "non-extractable", nonExtractable: true },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        data: {
          ...ingest.attachment,
          aiWarning: ingest.aiWarning,
          piiCounts: Object.keys(ingest.piiCounts).length > 0 ? ingest.piiCounts : undefined,
          nonExtractable: ingest.nonExtractable || undefined,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    // Do NOT delete the Drive file here — the client may retry ingest with
    // the same id; an unreferenced file in the draft folder is benign.
    console.error("[/api/drive/ingest] failed:", err);
    return NextResponse.json(
      { error: "File processing failed. Please try again." },
      { status: 500 }
    );
  }
}

type IngestBody = {
  driveFileId?: string;
  storageKey?: string;
  fileName?: string;
  mimeType?: string;
  meetingId?: string;
  sectionId?: string;
  itemId?: string;
  confirmNonExtractable?: boolean;
  aiConsent?: boolean;
  isPrivate?: boolean;
  declinedDescription?: string;
};

/**
 * The request body is JSON, or — when the browser also sends a small file's
 * bytes — multipart with the same JSON in a `meta` field and the bytes in
 * `file`. A malformed body reads as null and fails the required-field check.
 */
async function readIngestRequest(
  request: NextRequest
): Promise<{ body: IngestBody | null; inlineFile: File | null }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    const body = (await request.json().catch(() => null)) as IngestBody | null;
    return { body, inlineFile: null };
  }
  const form = await request.formData().catch(() => null);
  const meta = form?.get("meta");
  let body: IngestBody | null = null;
  if (typeof meta === "string") {
    try {
      body = JSON.parse(meta) as IngestBody;
    } catch {
      body = null;
    }
  }
  const file = form?.get("file");
  return { body, inlineFile: file instanceof File ? file : null };
}

/**
 * GET /api/drive/ingest — warm-up, sent when the uploader opens the file
 * picker.
 *
 * Almost every upload used to land on a cold server instance: uploads are
 * rare and each deploy replaces every instance. The cold start then sat on the
 * critical path — loading the PDF and name-detection libraries, minting a
 * Google token, opening the tenant database — before any real work began. The
 * user spends several seconds in the picker and the consent dialog before the
 * POST arrives, so this does that setup then instead.
 *
 * Same route file on purpose: on Vercel a route can be its own function, and
 * warming a different endpoint could warm a different function.
 *
 * Reads settings and opens connections; never touches a file, never calls a
 * model, never writes. Signed-in users with uploads enabled only, so it cannot
 * be used to spin up instances anonymously. Failures are logged and ignored —
 * a warm-up that fails just leaves the upload as slow as it was.
 */
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  const started = performance.now();
  const { cold } = recordWarmUp();
  const tenantId = await getTenantId();
  const [fileAiForWarm, writesToDrive] = await Promise.all([
    resolveFileAiParts(),
    driveWritesEnabled(tenantId),
  ]);

  const tasks: [string, Promise<unknown>][] = [
    // Every ingest path redacts at least the filename. This loads the redaction
    // settings, reads the staff-name roster (opening the tenant database), and
    // runs the name detector once.
    ["redaction", redactPii("Warm-up")],
    // The name pass's own setup: the dictionary and the model, waited for in
    // full. redactPii above stops waiting for the model at its time budget.
    ["names", warmNameDetector()],
  ];
  if (writesToDrive && tenantId) {
    tasks.push(["drive", credentialForTenant(tenantId).then(warmDriveClient)]);
  }
  if (readsFile(fileAiForWarm)) tasks.push(["pdf", warmTextExtractor()]);
  if (wantsAnalysis(fileAiForWarm)) tasks.push(["ai-settings", warmFileDescription()]);

  const settled = await Promise.allSettled(tasks.map(([, task]) => task));
  settled.forEach((outcome, i) => {
    if (outcome.status === "rejected") {
      console.warn(`[/api/drive/ingest] warm-up ${tasks[i][0]} failed (ignored):`, outcome.reason);
    }
  });
  console.log(
    `[/api/drive/ingest] warm-up instance=${cold ? "cold" : "warm"} ` +
      `${Math.round(performance.now() - started)}ms | ${tasks.map(([name]) => name).join(" ")}`
  );

  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

// DELETE /api/drive/ingest
// Removes an uploaded-but-never-ingested file (user cancelled the
// non-extractable confirmation). Same item permission check as POST; the
// file — Drive or hosted — must also be one no row records (driveFileInUse,
// hostedKeyInUse).
export async function DELETE(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const body = (await request.json().catch(() => null)) as {
    driveFileId?: string;
    storageKey?: string;
    meetingId?: string;
    sectionId?: string;
    itemId?: string;
  } | null;

  const driveFileId = typeof body?.driveFileId === "string" ? body.driveFileId.trim() : "";
  const storageKey = typeof body?.storageKey === "string" ? body.storageKey.trim() : "";
  const meetingId = body?.meetingId;
  const sectionId = body?.sectionId;
  const itemId = body?.itemId;
  if ((!driveFileId && !storageKey) || !meetingId || !sectionId || !itemId) {
    return NextResponse.json(
      { error: "Missing required fields: driveFileId or storageKey, plus meetingId, sectionId, itemId" },
      { status: 400 }
    );
  }

  const target = await validateAttachmentTarget(result.user, meetingId, sectionId, itemId);
  if ("response" in target) return target.response;
  const { meeting } = target;

  try {
    const tenantId = await getTenantId();
    if (storageKey) {
      if (!tenantId) return missingTenantResponse();
      const parsed = parseIncomingAttachmentKey(storageKey, tenantId);
      if (
        !parsed ||
        parsed.meetingId !== meetingId ||
        parsed.sectionId !== sectionId ||
        parsed.itemId !== itemId
      ) {
        return NextResponse.json(
          { error: "Hosted object key does not match this agenda item" },
          { status: 403 }
        );
      }
      // An ingested attachment keeps its incoming/ key, so the prefix check
      // above also matches every live file on this item. Only a key nothing
      // records is an abandoned upload (same rule as driveFileInUse below).
      if (await hostedKeyInUse(await getTenantDb(), storageKey)) {
        return NextResponse.json(
          { error: "File is already part of this agenda and cannot be removed here" },
          { status: 403 }
        );
      }
      await deleteStoredFile(
        { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: storageKey },
        tenantId
      );
      return NextResponse.json({ ok: true });
    }

    if (!meeting.driveFolderId) {
      return NextResponse.json(
        { error: "File is not in this meeting's Drive folder" },
        { status: 403 }
      );
    }
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    const parents = await getFileParents(cred, driveFileId).catch((): string[] => []);
    if (!parents.includes(meeting.driveFolderId)) {
      return NextResponse.json(
        { error: "File is not in this meeting's Drive folder" },
        { status: 403 }
      );
    }
    // The folder is the meeting's, not the item's: every other item's
    // attachments and the meeting's own files live there too. Only a file
    // nothing records yet is an abandoned upload.
    if (await driveFileInUse(await getTenantDb(), meeting, driveFileId)) {
      return NextResponse.json(
        { error: "File is already part of this agenda and cannot be removed here" },
        { status: 403 }
      );
    }
    await deleteFile(cred, driveFileId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[/api/drive/ingest] cleanup delete failed:", err);
    return NextResponse.json({ error: "Failed to delete file" }, { status: 500 });
  }
}
