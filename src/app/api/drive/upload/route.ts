import { NextRequest, NextResponse } from "next/server";
import { storedMimeType } from "@/lib/attachments/content-type";
import { requireAuth } from "@/lib/api-auth";
import { resolveMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { validateAttachmentTarget } from "@/lib/attachments/validate-target";
import { ingestAttachment } from "@/lib/attachments/ingest";
import { readsFile, resolveFileAiParts } from "@/lib/attachments/file-ai-parts";
import { ingestAttachmentBasic } from "@/lib/attachments/ingest-basic";
import { resolveAiConsent } from "@/lib/attachments/resolve-consent";

export const maxDuration = 60;

// POST /api/drive/upload
// Accepts multipart form data with: file, meetingId, sectionId, itemId
//
// NOTE: on serverless hosts the request body is capped well below
// MAX_UPLOAD_BYTES (Vercel rejects bodies over ~4.5 MB at the edge), so the
// client now uploads via /api/drive/upload-session + /api/drive/ingest. This
// route is kept as a compat fallback for small files.
export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // Two independent questions, in order. First: may this district upload at
  // all? driveUploadsEnabled is pro:false in the registry, so this is the
  // district's own off switch (records hold, documents live elsewhere), NOT a
  // plan check.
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

  const formData = await request.formData();
  const file = formData.get("file") as File | null;
  const meetingId = formData.get("meetingId") as string;
  const sectionId = formData.get("sectionId") as string;
  const itemId = formData.get("itemId") as string;
  const confirmNonExtractable = formData.get("confirmNonExtractable") === "true";
  const requestedConsent = formData.get("aiConsent") === "true";
  const requestedPrivate = formData.get("isPrivate") === "true";
  const declinedDescription = (formData.get("declinedDescription") as string) || undefined;

  if (!file || !meetingId || !sectionId || !itemId) {
    return NextResponse.json(
      { error: "Missing required fields: file, meetingId, sectionId, itemId" },
      { status: 400 }
    );
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
      { status: 413 }
    );
  }

  const target = await validateAttachmentTarget(result.user, meetingId, sectionId, itemId);
  if ("response" in target) return target.response;
  const { meeting, section, item } = target;

  const buffer = Buffer.from(await file.arrayBuffer());
  const actor = {
    id: result.user.id,
    label: result.user.email ?? result.user.name ?? result.user.id,
  };

  // Resolved once and passed into both the folder step below and
  // ingestAttachment/ingestAttachmentBasic, so the folder and the file it
  // uploads are guaranteed to agree on which credential is doing the writing.
  const tenantId = await getTenantId();
  const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;

  // AI file descriptions are off (the district switched them off, or the master
  // AI switch is), so consent is never resolved. Calling resolveAiConsent here
  // would be worse than redundant — it can return aiConsent:true under the
  // "always" mode and write a consent_override disclosure row, recording a
  // grant for processing that will never happen.
  if (!aiIngest) {
    try {
      const parentFolderId = await resolveMeetingDraftFolder(cred, meeting);
      const basic = await ingestAttachmentBasic({
        buffer,
        fileName: file.name,
        mimeType: storedMimeType(file.name, file.type),
        meeting,
        section,
        item,
        isPrivate: requestedPrivate,
        actor,
        placement: { kind: "upload", parentFolderId },
        logTag: "[/api/drive/upload]",
        cred,
      });
      return NextResponse.json({ data: basic.attachment }, { status: 201 });
    } catch (err) {
      console.error("[/api/drive/upload] Drive upload error:", err);
      return NextResponse.json(
        { error: "Google Drive upload failed. Please try again." },
        { status: 500 }
      );
    }
  }

  const consent = await resolveAiConsent(result.user, {
    section,
    item,
    meetingId,
    requestedConsent,
    requestedPrivate,
    declinedDescription,
  });
  if ("response" in consent) return consent.response;

  try {
    const parentFolderId = await resolveMeetingDraftFolder(cred, meeting);

    const ingest = await ingestAttachment({
      buffer,
      fileName: file.name,
      mimeType: storedMimeType(file.name, file.type),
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
      actor,
      placement: { kind: "upload", parentFolderId },
      logTag: "[/api/drive/upload]",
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
    console.error("[/api/drive/upload] Drive upload error:", err);
    return NextResponse.json(
      { error: "Google Drive upload failed. Please try again." },
      { status: 500 }
    );
  }
}
