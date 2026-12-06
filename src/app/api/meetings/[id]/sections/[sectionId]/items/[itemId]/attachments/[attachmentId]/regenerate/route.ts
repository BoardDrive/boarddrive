import { NextRequest, NextResponse } from "next/server";
import { resolveFileAiParts, wantsAnalysis } from "@/lib/attachments/file-ai-parts";
import { getTenantDb } from "@/lib/db/tenant-db";
import { resolveAiConsent } from "@/lib/attachments/resolve-consent";
import { recordDisclosure } from "@/lib/disclosure-log";
import { deriveDeclinedNaming } from "@/lib/attachments/filename";
import { attachments, meetings, agendaItems, sections } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { AI_BUCKET, requireAiQuota } from "@/lib/ai-quota";
import { getTenantId } from "@/lib/tenant";
import { renameFile } from "@/lib/google/drive";
import { fileRef, hasStoredBytes } from "@/lib/storage/file-ref";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { nameFromTypedDescription, attachmentSummaryWorkflow, withAiDispatchTracking, redactPii, describeFileBytes, aiFileName } from "@/ee";
import type { AiDispatch } from "@/ee";
import { start } from "workflow/api";
import { getAttachmentConsentMode } from "@/lib/ai-settings";

export const maxDuration = 60;

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/attachments/[attachmentId]/regenerate
// Regenerates the AI file name, short description, and attachment summary.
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
  const db = await getTenantDb();

  // Resolved once and reused for every Drive call in this route, and for the
  // summary workflow kicked off near the end.
  const tenantId = await getTenantId();
  const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;

  const { id, sectionId, itemId, attachmentId } = await params;

  // Regeneration re-asks only in "ask" mode. "always" / "never" were decided
  // centrally — including for regenerate — so those modes skip the consent modal.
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

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, title: true, isPrivate: true },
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

  const mode = await getAttachmentConsentMode();
  const parentPrivate = section.isPrivate || item.isPrivate;
  const consent = await resolveAiConsent(result.user, {
    section,
    item,
    meetingId: id,
    requestedConsent,
    requestedPrivate,
    declinedDescription,
    // Modal answer for "ask", and for "always" on private (treated like ask).
    // "never" never reaches a modal; "always" on public skips the modal.
    explicitRequest: mode === "ask" || (mode === "always" && parentPrivate),
  });
  if ("response" in consent) return consent.response;

  const actor = {
    id: result.user.id,
    label: result.user.email ?? result.user.name ?? result.user.id,
  };
  const ext0 = att.fileName.includes(".") ? "." + att.fileName.split(".").pop() : "";

  // Declined: the DOCUMENT is not sent. The uploader's own sentence replaces
  // the AI name and description — redacted first, because it is free text a
  // human typed and the stored fileName reaches every meeting-level prompt
  // later. That redacted sentence is then sent to the model to be turned into
  // a clean label; the file itself never is. Any existing summary is cleared,
  // since it was produced from content they have now withdrawn consent for.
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
      console.error("[regenerate] Could not redact the declined-consent naming:", err);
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
      console.error("[regenerate] Drive rename failed (continuing):", err);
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
        ? "regenerate: document not sent; redacted description sent for file naming"
        : "regenerate: nothing sent to AI",
    });

    return NextResponse.json({
      data: { fileName: declinedFileName, description: safe },
    });
  }

  // Up to two model calls follow — the description now, and the summary
  // workflow after only where the district has the (Pro) summary — and each is
  // one unit of the district's daily allowance. Charged here, after the auth,
  // capability and consent gates, and after the declined branch that sends no
  // document: a refusal must never spend budget, and a summary that will not
  // run must not either.
  const summaryEnabled = fileAi.summary;
  const quota = await requireAiQuota(AI_BUCKET, summaryEnabled ? 2 : 1);
  if (quota) return quota;

  const buffer = await getFileBuffer(stored, tenantId);

  // The same core the background job for emailed files uses: extract, redact,
  // send, and record what left. What stays here is this route's own policy — a
  // person asked for this, so the result overwrites, where the job only fills a
  // blank. The whole redacted text comes back for the summary workflow.
  const described = await describeFileBytes({
    buffer,
    mimeType: att.mimeType,
    fileName: att.fileName,
    tenantId,
    trigger: "request",
    wantSummaryText: true,
    disclosure: {
      attachmentId,
      meetingId: id,
      itemId,
      actorUserId: actor.id,
      actorLabel: actor.label,
      wasPrivate: consent.isPrivate,
      detail: {
        described: "regenerate: AI name and description regenerated",
        failed: "regenerate: description requested; the call failed before a result came back",
      },
    },
  });
  if (described.status === "failed") {
    console.error("[regenerate] AI error:", described.error);
    return NextResponse.json({ error: described.error }, { status: 500 });
  }
  if (described.status === "no_text") {
    return NextResponse.json({ error: "AI description generation failed" }, { status: 500 });
  }
  const { analysis, extractedText, piiCounts } = described;

  const ext = att.fileName.includes(".") ? "." + att.fileName.split(".").pop() : "";
  const newFileName = fileAi.rename
    ? aiFileName(analysis.fileName, meeting.date, meeting.title, ext)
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
      aiSummary: null,
      aiConsent: true,
      isPrivate: consent.isPrivate,
      updatedAt: new Date(),
    })
    .where(and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)));

  // Kick off the summary workflow asynchronously — only where the district has
  // the (Pro) summary. The description above is on every plan; this is not.
  // tenantId resolved once, near the top.
  if (summaryEnabled) {
    try {
      if (!tenantId) throw new Error("No tenant context");
      await start(attachmentSummaryWorkflow, [{
        attachmentId: att.id,
        driveFileId: att.driveFileId,
        mimeType: att.mimeType,
        fileName: newFileName,
        itemTitle: item.title,
        tenantId,
        extractedText,
        disclosure: {
          meetingId: id,
          agendaItemId: itemId,
          actor: { userId: actor.id, label: actor.label },
          detail: "AI attachment summary regenerated",
        },
      }]);
    } catch (err) {
      console.error("[regenerate] Failed to start summary workflow:", err);
    }
  }

  return NextResponse.json({
    data: {
      fileName: newFileName,
      description: newDescription,
      piiCounts: Object.keys(piiCounts).length > 0 ? piiCounts : undefined,
    },
  });
}
