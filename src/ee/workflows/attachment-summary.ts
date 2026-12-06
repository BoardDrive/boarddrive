import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { summarizeAttachmentForMeeting } from "@/ee/ai";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import { recordAiSend, stampAiSend, type AiActor } from "@/lib/ai-privacy";
import { fileRef } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";

export interface AttachmentSummaryPayload {
  attachmentId: string;
  driveFileId?: string | null;
  mimeType: string;
  fileName: string;
  itemTitle: string;
  tenantId: string;
  // Pre-extracted, pre-redacted text from the upload route. When present, the
  // workflow skips the second Drive download + extraction + DLP pass and feeds
  // this text straight into the summary LLM call.
  extractedText?: string | null;
  /**
   * When present, this run writes its own disclosure row (who asked, and which
   * model received the document text), stamped once the model call settles.
   * Optional so a caller that already logged the send can leave it out.
   */
  disclosure?: {
    meetingId: string;
    agendaItemId: string | null;
    actor: AiActor | null;
    detail: string;
  } | null;
}

// Both summarize steps take tenantId for the same reason saveAttachmentSummary
// does: a durable step has no request context, so prompt resolution can't fall
// back to ambient headers. Without it getPrompt() silently served the built-in
// default instead of the district's customized prompt.
async function downloadAndSummarize(
  attachmentId: string,
  mimeType: string,
  fileName: string,
  itemTitle: string,
  tenantId: string,
  disclosureRowId: string | null
): Promise<string> {
  "use step";
  // Durable step: re-resolve the row rather than trusting a payload captured
  // before a suspension. Hosted and Drive bytes both go through the facade.
  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({
    where: eq(attachments.id, attachmentId),
  });
  const ref = row ? fileRef(row) : null;
  if (ref?.kind !== "drive" && ref?.kind !== "hosted") {
    throw new Error("Attachment has no stored bytes to summarize");
  }
  const buffer = await getFileBuffer(ref, tenantId);
  // Established inside the step, not around the workflow: a durable step can
  // resume in a fresh invocation, so ambient context set outside it is gone by
  // the time the model call runs — the same reason the credential above is
  // re-resolved here rather than passed in.
  return trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        summarizeAttachmentForMeeting(buffer, mimeType, fileName, itemTitle, { tenantId })
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );
}

async function summarizeFromExtractedText(
  extractedText: string,
  mimeType: string,
  fileName: string,
  itemTitle: string,
  tenantId: string,
  disclosureRowId: string | null
): Promise<string> {
  "use step";
  return trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        summarizeAttachmentForMeeting(Buffer.alloc(0), mimeType, fileName, itemTitle, {
          extractedText,
          tenantId,
        })
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );
}

/** The row for this send, written after consent is re-checked and before the model call. */
async function recordSummaryDisclosure(
  meetingId: string,
  agendaItemId: string | null,
  actor: AiActor | null,
  detail: string,
  tenantId: string
): Promise<string | null> {
  "use step";
  return recordAiSend({
    meetingId,
    agendaItemId,
    actorUserId: actor?.userId ?? null,
    actorLabel: actor?.label ?? null,
    detail,
    tenantId,
  });
}

/**
 * Re-read consent from the row immediately before sending.
 *
 * `ingest.ts` only starts this workflow when consent was granted, so on the
 * happy path this is redundant. It is not redundant on the durable path: a
 * workflow step can suspend and retry minutes or hours later, and in that
 * window the uploader may have regenerated the attachment with consent
 * declined (which sets `aiConsent = false` and clears the summary). Without
 * this check the retry would re-send content whose consent was withdrawn and
 * write the summary back. The start-time gate cannot see that.
 */
async function consentStillGranted(attachmentId: string, tenantId: string): Promise<boolean> {
  "use step";
  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({
    where: eq(attachments.id, attachmentId),
    columns: { aiConsent: true },
  });
  if (!row?.aiConsent) {
    console.log(
      `[attachment-summary-workflow] Skipped: consent not granted for attachment ${attachmentId}`
    );
    return false;
  }
  return true;
}

async function saveAttachmentSummary(
  attachmentId: string,
  summary: string,
  tenantId: string
): Promise<void> {
  "use step";

  // Durable step: ambient request context can't be trusted across step
  // suspension, so resolve the tenant DB from the payload's tenantId.
  // Physical isolation replaces the old EXISTS tenant guard — the UPDATE
  // can only ever touch rows in this tenant's database.
  const db = await getTenantDb(tenantId);
  const updated = await db
    .update(attachments)
    .set({ aiSummary: summary, aiSummaryAt: new Date(), updatedAt: new Date() })
    .where(eq(attachments.id, attachmentId))
    .returning({ id: attachments.id });

  if (updated.length === 0) {
    // The handle is this tenant's own database, so no row means the
    // attachment was deleted while the summary ran (an uploader removing a
    // file seconds after adding it). Expected, not a fault: warn and exit
    // cleanly so the runtime doesn't retry. A failed write still throws.
    console.warn(
      `[attachment-summary-workflow] Skipped: attachment ${attachmentId} was deleted before its summary was saved (tenant ${tenantId})`
    );
  }
}

export async function attachmentSummaryWorkflow(
  payload: AttachmentSummaryPayload
): Promise<void> {
  "use workflow";
  const { attachmentId, mimeType, fileName, itemTitle, extractedText, tenantId } = payload;
  if (!(await consentStillGranted(attachmentId, tenantId))) return;
  const d = payload.disclosure;
  const disclosureRowId = d
    ? await recordSummaryDisclosure(d.meetingId, d.agendaItemId, d.actor, d.detail, tenantId)
    : null;
  const summary = extractedText
    ? await summarizeFromExtractedText(
        extractedText,
        mimeType,
        fileName,
        itemTitle,
        tenantId,
        disclosureRowId
      )
    : await downloadAndSummarize(attachmentId, mimeType, fileName, itemTitle, tenantId, disclosureRowId);
  await saveAttachmentSummary(attachmentId, summary, tenantId);
}
