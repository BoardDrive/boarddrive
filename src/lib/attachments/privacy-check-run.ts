/**
 * The attachment privacy check (beta `attachmentPrivacyCheckEnabled`), run on
 * one uploaded file after the upload's response has been sent.
 *
 * Ingest inserts the attachment with `privacyLevel: "pending"` and hands this
 * to `after()`, so the uploader never waits on it. This writes the result back
 * onto the row. Every way it can fail ends with the row at "unknown", which
 * still stops at publish — and a run that dies outright leaves "pending",
 * which stops there too. Nothing here can make a file read as clean without a
 * model saying so.
 *
 * Runs outside any reliance on request state: the tenant is passed in and
 * handed to every read.
 */

import {
  checkAttachmentPrivacy,
  extractRawTextForRedaction,
  redactPii,
  withAiDispatchTracking,
  withPiiTracking,
} from "@/ee";
import type { AiDispatch, PiiCounts } from "@/ee";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { recordDisclosure } from "@/lib/disclosure-log";
import { AI_BUCKET, consumeAiQuota } from "@/lib/ai-quota";
import { DEFAULT_FULL_EXTRACT_CHARS, DEFAULT_PDF_SUMMARY_PAGES } from "@/lib/constants";
import { fileLogLabel } from "@/lib/attachments/filename";
import {
  assessSensitivity,
  decisionToJudgement,
  type SensitivityLevel,
} from "@/lib/attachments/sensitivity";

interface PrivacyCheckJob {
  tenantId: string;
  attachmentId: string;
  meetingId: string;
  agendaItemId: string;
  /** The name the file was uploaded under — redacted here before it is sent. */
  originalFileName: string;
  mimeType: string;
  buffer: Buffer;
  /**
   * The full extract, already redacted, when the description call made it.
   * Null when it did not run (descriptions and renaming off) or its full-text
   * redaction failed: the file is then extracted and redacted here.
   */
  redactedText: string | null;
  /** The redactor's counts over `redactedText`; ignored when that is null. */
  piiCounts: PiiCounts | null;
  wasPrivate: boolean;
  actor: { id: string; label: string };
  logTag: string;
}

async function save(
  job: PrivacyCheckJob,
  level: SensitivityLevel,
  reasons: string[]
): Promise<void> {
  const db = await getTenantDb(job.tenantId);
  // Only over the "pending" this run was started for: never overwrite a result
  // that something else has since written.
  await db
    .update(attachments)
    .set({ privacyLevel: level, privacyReasons: reasons, privacyCheckedAt: new Date() })
    .where(and(eq(attachments.id, job.attachmentId), eq(attachments.privacyLevel, "pending")));
}

const NOT_CHECKED = "The privacy check could not run on this file. Look at it before publishing.";

/** Never throws: it runs after the response, where a throw has no one to tell. */
export async function runPrivacyCheck(job: PrivacyCheckJob): Promise<void> {
  const label = fileLogLabel(job.originalFileName);
  try {
    // One unit of the district's daily allowance, like every other model call.
    // Out of budget is "not checked", never "clean".
    const quota = await consumeAiQuota(job.tenantId, AI_BUCKET, 1);
    if (!quota.allowed) {
      await save(job, "unknown", [
        `Not checked: the district reached its daily limit of ${quota.limit} AI requests. Look at it before publishing.`,
      ]);
      return;
    }

    let document = job.redactedText;
    let counts = job.piiCounts;
    if (document === null) {
      const raw = (await extractRawTextForRedaction(job.buffer, job.mimeType, job.originalFileName, {
        maxChars: DEFAULT_FULL_EXTRACT_CHARS,
        maxPages: DEFAULT_PDF_SUMMARY_PAGES,
      })) as string | null;
      if (!raw) {
        const a = assessSensitivity({ hasText: false, model: null, piiCounts: null });
        await save(job, a.level, a.reasons);
        return;
      }
      // Fails closed: a throw lands in the catch below, and nothing is sent.
      const tracked = await withPiiTracking(() => redactPii(raw, job.tenantId));
      document = tracked.result;
      counts = tracked.counts;
    }
    const fileName = await redactPii(job.originalFileName, job.tenantId);

    const { result: decision, dispatch } = await withAiDispatchTracking(() =>
      checkAttachmentPrivacy({ fileName, document: document!, tenantId: job.tenantId })
    );
    if (dispatch) await recordSend(job, dispatch);

    const a = assessSensitivity({
      hasText: true,
      model: decision ? decisionToJudgement(decision) : null,
      piiCounts: counts,
    });
    // No answer and no local signal reads "Not checked for confidential
    // records" from assessSensitivity; say plainly that the check failed.
    await save(job, a.level, decision ? a.reasons : a.level === "unknown" ? [NOT_CHECKED] : a.reasons);
    console.log(
      `${job.logTag} Privacy check for ${job.attachmentId} (${label}): ${a.level}` +
        (decision ? ` p=${decision.confidential.toFixed(2)}` : " (no answer)")
    );
  } catch (err) {
    console.error(`${job.logTag} Privacy check failed for ${job.attachmentId} (${label}):`, err);
    await save(job, "unknown", [NOT_CHECKED]).catch((saveErr) =>
      console.error(`${job.logTag} Could not record the failed privacy check:`, saveErr)
    );
  }
}

/** The check is a second send of the document's redacted text: log it as one. */
async function recordSend(job: PrivacyCheckJob, dispatch: AiDispatch): Promise<void> {
  await recordDisclosure({
    tenantId: job.tenantId,
    attachmentId: job.attachmentId,
    meetingId: job.meetingId,
    agendaItemId: job.agendaItemId,
    event: "ai_sent",
    aiConsent: true,
    actorUserId: job.actor.id,
    actorLabel: job.actor.label,
    wasPrivate: job.wasPrivate,
    dispatch,
    detail: "attachment privacy check: redacted full text sent to the decision model",
  });
}
