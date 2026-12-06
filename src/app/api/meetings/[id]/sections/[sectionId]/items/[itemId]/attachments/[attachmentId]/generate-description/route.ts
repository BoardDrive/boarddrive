import { NextRequest, NextResponse } from "next/server";
import { resolveFileAiParts, wantsAnalysis } from "@/lib/attachments/file-ai-parts";
import { getTenantDb } from "@/lib/db/tenant-db";
import { resolveAiConsent } from "@/lib/attachments/resolve-consent";
import { recordDisclosure } from "@/lib/disclosure-log";
import { deriveDeclinedNaming } from "@/lib/attachments/filename";
import { attachments, meetings, agendaItems, sections } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireAiQuota } from "@/lib/ai-quota";

export const maxDuration = 60;
import { renameFile } from "@/lib/google/drive";
import { fileRef, hasStoredBytes } from "@/lib/storage/file-ref";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { generateFileDescription, nameFromTypedDescription, withAiTracking, withAiDispatchTracking, redactPii } from "@/ee";
import type { AiDispatch, PiiCounts, PiiDetail } from "@/ee";

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/attachments/[attachmentId]/generate-description
export async function POST(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      sectionId: string;
      itemId: string;
      attachmentId: string;
    }>;
  }
) {
  const result = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in result) return result.response;
  // Either half of the name/description call is enough to run it; each half
  // is then applied only where its own switch is on.
  const fileAi = await resolveFileAiParts();
  if (!wantsAnalysis(fileAi)) {
    return NextResponse.json(
      { error: "File renaming and file short descriptions are turned off for this district." },
      { status: 403 }
    );
  }

  const quota = await requireAiQuota();
  if (quota) return quota;
  const db = await getTenantDb();

  // Resolved once and reused for every Drive call in this route.
  const tenantId = await getTenantId();
  const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;

  const { id, sectionId, itemId, attachmentId } = await params;

  // Same fresh-decision rule as regenerate — see that route.
  const body = (await request.json().catch(() => null)) as {
    aiConsent?: boolean;
    isPrivate?: boolean;
    declinedDescription?: string;
  } | null;
  const requestedConsent = body?.aiConsent === true;
  const requestedPrivate = body?.isPrivate === true;
  const declinedDescription =
    typeof body?.declinedDescription === "string" ? body.declinedDescription : undefined;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
  });
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Verify the section belongs to this tenant-validated meeting, and the item
  // belongs to that section. Prevents access via (itemId, attachmentId) pairs
  // from another tenant's meeting.
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, isPrivate: true },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  const att = await db.query.attachments.findFirst({
    where: and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)),
  });
  if (!att) {
    return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
  }
  if (!hasStoredBytes(att)) {
    return NextResponse.json({ error: "Attachment has no stored file" }, { status: 400 });
  }
  if (!tenantId) return missingTenantResponse();
  const stored = storedRefFromRow(att, tenantId);
  if (!stored) {
    return NextResponse.json({ error: "Attachment has no stored file" }, { status: 400 });
  }

  const consent = await resolveAiConsent(result.user, {
    section,
    item,
    meetingId: id,
    requestedConsent,
    requestedPrivate,
    declinedDescription,
    // A human just answered the modal for this specific file.
    explicitRequest: true,
  });
  if ("response" in consent) return consent.response;

  const actor = {
    id: result.user.id,
    label: result.user.email ?? result.user.name ?? result.user.id,
  };
  const ext0 = att.fileName.includes(".") ? "." + att.fileName.split(".").pop() : "";

  if (!consent.aiConsent) {
    let naming: { base: string; description: string | null; refined: boolean };
    // Tracked even on the declined path: the typed sentence IS a disclosure,
    // so the row recording it should name the model that received it.
    let declinedDispatch: AiDispatch | null = null;
    try {
      const tracked = await withAiDispatchTracking(() =>
        deriveDeclinedNaming({
          typed: consent.declinedDescription,
          originalFileName: att.fileName,
          redact: (t) => redactPii(t),
          // Only the uploader's redacted sentence reaches the model — never the
          // document, and never the stored filename.
          refine: nameFromTypedDescription
            ? (safe) =>
                nameFromTypedDescription(safe) as Promise<{
                  fileName: string;
                  description: string;
                } | null>
            : undefined,
        })
      );
      naming = tracked.result;
      declinedDispatch = tracked.dispatch;
    } catch (err) {
      console.error("[generate-description] Could not redact the declined-consent naming:", err);
      return NextResponse.json(
        { error: "Could not process the description. Please try again." },
        { status: 500 }
      );
    }
    const safe = naming.description;
    const declinedFileName = `${naming.base} - ${meeting.date} ${meeting.title}${ext0}`;

    try {
      if (fileRef(att)?.kind === "drive" && att.driveFileId) {
        await renameFile(cred, att.driveFileId, declinedFileName);
      }
    } catch (err) {
      console.error("[generate-description] Drive rename failed (continuing):", err);
    }
    await db
      .update(attachments)
      .set({
        fileName: declinedFileName,
        description: safe || null,
        aiSummary: null,
        aiConsent: false,
        isPrivate: consent.isPrivate,
        updatedAt: new Date(),
      })
      .where(and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)));

    await recordDisclosure({
      attachmentId,
      meetingId: id,
      agendaItemId: itemId,
      event: "consent_declined",
      aiConsent: false,
      actorUserId: actor.id,
      actorLabel: actor.label,
      wasPrivate: consent.isPrivate,
      dispatch: declinedDispatch,
      detail: naming.refined
        ? "generate-description: document not sent; redacted description sent for file naming"
        : "generate-description: nothing sent to AI",
    });

    return NextResponse.json({ data: { fileName: declinedFileName, description: safe } });
  }

  const buffer = await getFileBuffer(stored, tenantId);
  let analysis: { fileName: string; description: string } | null;
  let piiCounts: PiiCounts = {};
  let piiDetail: PiiDetail = {};
  let aiDispatch: AiDispatch | null = null;
  try {
    const tracked = await withAiTracking(
      () => generateFileDescription(buffer, att.mimeType, att.fileName) as Promise<{ fileName: string; description: string } | null>
    );
    analysis = tracked.result;
    piiCounts = tracked.counts;
    piiDetail = tracked.detail;
    aiDispatch = tracked.dispatch;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[generate-description] AI error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
  if (!analysis) {
    return NextResponse.json({ error: "AI description generation failed" }, { status: 500 });
  }

  const ext = att.fileName.includes(".") ? "." + att.fileName.split(".").pop() : "";
  const newFileName = fileAi.rename
    ? `${analysis.fileName} - ${meeting.date} ${meeting.title}${ext}`
    : att.fileName;
  const newDescription = fileAi.describe ? analysis.description : att.description;

  if (fileAi.rename && stored.kind === "drive") {
    await renameFile(cred, stored.driveFileId, newFileName);
  }
  await db
    .update(attachments)
    .set({
      fileName: newFileName,
      description: newDescription,
      aiConsent: true,
      isPrivate: consent.isPrivate,
      updatedAt: new Date(),
    })
    .where(and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)));

  await recordDisclosure({
    attachmentId,
    meetingId: id,
    agendaItemId: itemId,
    event: "ai_sent",
    aiConsent: true,
    actorUserId: actor.id,
    actorLabel: actor.label,
    wasPrivate: consent.isPrivate,
    piiCounts: piiDetail,
    dispatch: aiDispatch,
    detail: "generate-description: AI description regenerated",
  });

  return NextResponse.json({
    data: {
      fileName: newFileName,
      description: newDescription,
      piiCounts: Object.keys(piiCounts).length > 0 ? piiCounts : undefined,
    },
  });
}
