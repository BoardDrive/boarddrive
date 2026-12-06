/**
 * Start the background jobs that describe and summarize an emailed file.
 *
 * Runs after the file is stored and only for a file the district's consent mode
 * covers (`resolveAttachmentAiEligibility`, decided by the caller). Two
 * independent durable workflows, so either can fail or be skipped without the
 * other:
 *
 *   - `attachmentDescriptionWorkflow` — a short description and a cleaner name.
 *     New; the upload pipeline does this inline, which needs a request.
 *   - `attachmentSummaryWorkflow`     — the summary. The existing job the upload
 *     pipeline also starts, used unchanged: it already takes `tenantId` and
 *     re-reads consent from the row before it sends anything.
 *
 * Why background rather than in the webhook's request, as an upload would: a
 * webhook has no request context, so the inline pipeline's ambient tenant lookups
 * would answer for nobody (see `ai-eligibility.ts`); five files described one
 * after another could outrun the 60 seconds this route has; and an AI failure
 * must never be able to fail an intake that has already saved its item. The
 * cost is that the file shows its cleaned-up name for a short while before the
 * AI name replaces it.
 *
 * Each model call is charged to the district's daily AI allowance first, as the
 * intake's own model call is: an emailed file is the one place AI spend can be
 * triggered by someone who is not signed in, so the cap is not optional here.
 * A call the cap refuses is simply not started; the file stays stored.
 *
 * Never throws. A job that fails to START is logged and the file stays as it is.
 */
import { start } from "workflow/api";
import { attachmentDescriptionWorkflow, attachmentSummaryWorkflow } from "@/ee";
import { consumeAiQuota } from "@/lib/ai-quota";

const LOG_TAG = "[/api/inbound/email]";

export interface StoredAttachmentForAi {
  attachmentId: string;
  /** The name it was stored under — what the description job is told to expect. */
  fileName: string;
  mimeType: string;
}

/** Returns the ids of the attachments for which at least one job was started. */
export async function startAttachmentAi(args: {
  tenantId: string;
  item: { title: string };
  meeting: { date: string; title: string };
  files: StoredAttachmentForAi[];
  /** Start the description/rename job, and the summary job. The caller has
   *  already checked each one's capabilities and the consent mode; the
   *  description job re-checks which halves to apply when it runs. */
  describe: boolean;
  summary: boolean;
}): Promise<Set<string>> {
  const { tenantId, item, meeting, files, describe, summary } = args;
  const started = new Set<string>();

  for (const file of files) {
    // One unit for each model call: the description, then the summary.
    if (describe && (await withinQuota(tenantId))) {
      try {
        await start(attachmentDescriptionWorkflow, [
          {
            attachmentId: file.attachmentId,
            tenantId,
            meeting: { date: meeting.date, title: meeting.title },
            expectedFileName: file.fileName,
          },
        ]);
        started.add(file.attachmentId);
      } catch (err) {
        console.error(`${LOG_TAG} could not start the description job:`, err);
      }
    }

    if (summary && (await withinQuota(tenantId))) {
      try {
        await start(attachmentSummaryWorkflow, [
          {
            attachmentId: file.attachmentId,
            mimeType: file.mimeType,
            fileName: file.fileName,
            itemTitle: item.title,
            tenantId,
            // The job extracts and redacts the text itself, and fails closed.
            extractedText: null,
          },
        ]);
        started.add(file.attachmentId);
      } catch (err) {
        console.error(`${LOG_TAG} could not start the summary job:`, err);
      }
    }
  }
  return started;
}

async function withinQuota(tenantId: string): Promise<boolean> {
  try {
    return (await consumeAiQuota(tenantId)).allowed;
  } catch (err) {
    // consumeAiQuota fails open by design; this only catches it being unable to
    // run at all. For a path anyone can reach, "cannot tell" is a no.
    console.error(`${LOG_TAG} could not check the AI allowance (not starting AI):`, err);
    return false;
  }
}
