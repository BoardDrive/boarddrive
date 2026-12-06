import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { storedMimeType } from "@/lib/attachments/content-type";
import { requireAuth } from "@/lib/api-auth";
import { refuseDriveGrantWhileImpersonating } from "@/lib/google/impersonation-guard";
import { resolveMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { getValidAccessToken } from "@/lib/google/token";
import { validateAttachmentTarget } from "@/lib/attachments/validate-target";
import { ingestAttachment } from "@/lib/attachments/ingest";
import { readsFile, resolveFileAiParts } from "@/lib/attachments/file-ai-parts";
import { ingestAttachmentBasic } from "@/lib/attachments/ingest-basic";
import { resolveAiConsent } from "@/lib/attachments/resolve-consent";
import { incomingAttachmentPath } from "@/lib/storage/paths";
import { putHostedFile } from "@/lib/storage/files";
import { getFileWritesTo } from "@/lib/storage/writes-to";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { missingTenantResponse } from "@/lib/storage/tenant";

export const maxDuration = 60;

// Google Workspace MIME types that need to be exported (not downloaded directly)
const EXPORT_MAP: Record<string, { mimeType: string; ext: string }> = {
  "application/vnd.google-apps.document": {
    mimeType: "application/pdf",
    ext: ".pdf",
  },
  "application/vnd.google-apps.spreadsheet": {
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: ".xlsx",
  },
  "application/vnd.google-apps.presentation": {
    mimeType: "application/pdf",
    ext: ".pdf",
  },
};

// POST /api/drive/copy-from-drive
// Downloads a file from the user's Drive and re-uploads it to the service account's folder
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // Reads the signed-in person's own Drive with their token; while
  // impersonating, that person is the target.
  const refused = await refuseDriveGrantWhileImpersonating();
  if (refused) return refused;

  const gate = await requireFeature("driveUploadsEnabled");
  if (gate) return gate;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { sourceFileId, fileName, mimeType, meetingId, sectionId, itemId, confirmNonExtractable } =
    body;
  const requestedConsent = body?.aiConsent === true;
  const requestedPrivate = body?.isPrivate === true;
  const declinedDescription =
    typeof body?.declinedDescription === "string" ? body.declinedDescription : undefined;

  if (!sourceFileId || !fileName || !meetingId || !sectionId || !itemId) {
    return NextResponse.json(
      {
        error:
          "Missing required fields: sourceFileId, fileName, meetingId, sectionId, itemId",
      },
      { status: 400 }
    );
  }

  const target = await validateAttachmentTarget(result.user, meetingId, sectionId, itemId);
  if ("response" in target) return target.response;
  const { meeting, section, item } = target;

  // Second: which pipeline processes the bytes. The AI pipeline runs when the
  // district has any of the three file AI switches on — description and
  // renaming (every plan) or the background summary (Pro) — each the district's
  // own toggle with the master AI switch folded in by featureEnabled.
  // ingestAttachmentBasic imports nothing from @/ee — see
  // src/lib/attachments/ingest-basic.ts.
  const fileAi = await resolveFileAiParts();
  const aiIngest = readsFile(fileAi);
  const { summary } = fileAi;

  // Without AI ingest there is nothing to consent to, so consent is never
  // resolved (see the note in /api/drive/upload: resolveAiConsent could return
  // aiConsent:true under the "always" mode and record a grant for processing
  // that never happens). The AI path resolves it before the download so a
  // refusal costs no bytes.
  const consent = aiIngest
    ? await resolveAiConsent(result.user, {
        section,
        item,
        meetingId,
        requestedConsent,
        requestedPrivate,
        declinedDescription,
      })
    : null;
  if (consent && "response" in consent) return consent.response;

  try {
    // Get the user's valid access token to read from their Drive
    const accessToken = await getValidAccessToken(result.user.id);

    // Download file from user's Drive
    const isWorkspaceFile = mimeType in EXPORT_MAP;
    const exportInfo = EXPORT_MAP[mimeType];

    let downloadUrl: string;
    if (isWorkspaceFile && exportInfo) {
      // Export Google Workspace files (Docs, Sheets, Slides) to a standard format
      downloadUrl = `https://www.googleapis.com/drive/v3/files/${sourceFileId}/export?mimeType=${encodeURIComponent(exportInfo.mimeType)}`;
    } else {
      downloadUrl = `https://www.googleapis.com/drive/v3/files/${sourceFileId}?alt=media`;
    }

    const downloadRes = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!downloadRes.ok) {
      const errText = await downloadRes.text();
      console.error("[/api/drive/copy-from-drive] Drive download failed:", errText);
      return NextResponse.json(
        { error: "Failed to download file from Google Drive" },
        { status: 502 }
      );
    }

    // Reject oversize files before buffering. For Google Workspace exports the
    // export size is only known after the response arrives, so we check
    // Content-Length here rather than via getFileMetadata up front.
    const advertisedSize = Number(downloadRes.headers.get("content-length") ?? "");
    if (Number.isFinite(advertisedSize) && advertisedSize > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
        { status: 413 }
      );
    }

    const buffer = Buffer.from(await downloadRes.arrayBuffer());
    if (buffer.length > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
        { status: 413 }
      );
    }
    const actualFileName = isWorkspaceFile
      ? fileName.replace(/\.[^.]*$/, "") + exportInfo!.ext
      : fileName;
    // The exported type for a Google-native file, otherwise decided by the name
    // (content-type.ts) — never the type the caller sent.
    const actualMimeType = isWorkspaceFile ? exportInfo!.mimeType : storedMimeType(actualFileName, mimeType);

    const tenantId = await getTenantId();

    // Where the picked file LANDS is a separate question from where it came
    // from. The Picker read above used the signed-in user's own `drive.file`
    // grant; storage follows the district's configured destination, so a
    // hosted district gets the file in Blob without ever touching a service
    // account or a Shared Drive (which it very likely does not have).
    const writesTo = tenantId ? await getFileWritesTo(tenantId) : "hosted";

    let placement: Parameters<typeof ingestAttachment>[0]["placement"];
    // Undefined on the hosted path — there is no Drive credential to resolve,
    // and resolveMeetingDraftFolder would fail for a district without Drive.
    let cred: Awaited<ReturnType<typeof credentialForTenant>> | undefined;

    if (writesTo === "hosted") {
      if (!tenantId) return missingTenantResponse();
      const key = incomingAttachmentPath({
        tenantId,
        meetingId,
        sectionId,
        itemId,
        uploadId: crypto.randomUUID(),
        fileName: actualFileName,
      });
      // The shared pipeline only re-puts hosted bytes when normalization
      // rewrote them — it assumes the browser already PUT them via a presigned
      // token. Here the bytes only exist in memory, so this route writes them.
      // An ingest failure below leaves the object under `incoming/`, which the
      // orphan sweep reclaims after a day, same as an abandoned browser upload.
      await putHostedFile({
        tenantId,
        key,
        buffer,
        contentType: actualMimeType,
      });
      placement = { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key };
    } else {
      // Resolved once and passed into both the folder step and
      // ingestAttachment, so the folder and the file it uploads are guaranteed
      // to agree on which credential is doing the writing.
      cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      placement = {
        kind: "upload",
        parentFolderId: await resolveMeetingDraftFolder(cred, meeting),
      };
    }

    const actor = {
      id: result.user.id,
      label: result.user.email ?? result.user.name ?? result.user.id,
    };

    // No AI ingest for this district — basic ingest, honoring the requested
    // private flag directly (no consent to resolve).
    if (!aiIngest) {
      const basic = await ingestAttachmentBasic({
        buffer,
        fileName: actualFileName,
        mimeType: actualMimeType,
        meeting,
        section,
        item,
        isPrivate: requestedPrivate,
        actor,
        placement,
        logTag: "[/api/drive/copy-from-drive]",
        cred,
      });
      return NextResponse.json({ data: basic.attachment }, { status: 201 });
    }

    // AI path — aiIngest is true here, so consent was resolved above.
    const ingest = await ingestAttachment({
      buffer,
      fileName: actualFileName,
      mimeType: actualMimeType,
      meeting,
      section,
      item,
      confirmNonExtractable: confirmNonExtractable === true,
      aiConsent: consent!.aiConsent,
      summary,
      describe: fileAi.describe,
      rename: fileAi.rename,
      privacy: fileAi.privacy,
      isPrivate: consent!.isPrivate,
      declinedDescription: consent!.declinedDescription,
      actor,
      placement,
      logTag: "[/api/drive/copy-from-drive]",
      cred,
    });

    if (ingest.status === "non-extractable") {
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
    console.error("[/api/drive/copy-from-drive] Drive copy error:", err);
    return NextResponse.json(
      { error: "Google Drive copy failed. Please try again." },
      { status: 500 }
    );
  }
}
