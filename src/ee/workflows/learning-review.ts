import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  agendaItemReviews as agendaItemReviewsTable,
  policyDocuments as policyDocumentsTable,
  policyChunks as policyChunksTable,
  jobs as jobsTable,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { generateItemLearningReview, extractTextFromFile } from "@/ee/ai";
import type { LearningReviewAttachment } from "@/ee/ai";
import { trackAiDispatch, type AiDispatch } from "@/ee/ai/dispatch";
import { stampAiSend } from "@/lib/ai-privacy";
import { plainTextToParagraphHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { fileRef } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";
import { DEFAULT_FULL_EXTRACT_CHARS, DEFAULT_PDF_SUMMARY_PAGES } from "@/lib/constants";

export interface LearningReviewPayload {
  agendaItemId: string;
  tenantId: string;
  /** jobs.id row to update as this workflow progresses. */
  jobId: string;
  /**
   * Disclosure row written by the route BEFORE starting this workflow — same
   * reasoning as legal-review.ts's LegalReviewPayload.disclosureRowId.
   */
  disclosureRowId: string | null;
}

/** What's stored in agendaItemReviews.content (jsonb) for kind = LEARNING. */
export interface StoredLearningReviewContent {
  /**
   * Single model, unlike LEGAL and CONTRACT — see generateItemLearningReview
   * for why this lens doesn't earn a second opinion. The client normalizes
   * both shapes before rendering.
   */
  model: string;
  text: string;
  /**
   * The district learning-goals document this review was grounded on, for
   * the "Sources" pill — null when the district hasn't given that role to a
   * Library document, which is a supported case rather than a failure.
   */
  source: { documentId: string; documentTitle: string } | null;
}

/**
 * Total extracted attachment characters handed to one review. Each file is
 * already capped at DEFAULT_FULL_EXTRACT_CHARS (~10 pages); this bounds a
 * board packet with twenty of them, which would otherwise be the single most
 * expensive prompt the app can build.
 */
const MAX_TOTAL_ATTACHMENT_CHARS = 120_000;

// ── Step: load the item, its attachment text, and the learning plan ──

interface ItemForLearningReview {
  title: string;
  description: string;
  recommendedAction: string;
  attachments: LearningReviewAttachment[];
  learningPlanText: string | null;
  learningPlanDocument: { id: string; title: string } | null;
}

async function loadItemForLearningReview(
  agendaItemId: string,
  tenantId: string
): Promise<ItemForLearningReview> {
  "use step";
  const db = await getTenantDb(tenantId);
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, agendaItemId),
  });
  if (!item) throw new Error(`Agenda item ${agendaItemId} not found in tenant ${tenantId}`);

  // Deliberately NOT filtered through aiVisibleAttachments() — same carve-out
  // as the Legal and Contract loaders, for the reason documented on that
  // function in ai-privacy.ts: a targeted review's audience is already the
  // board, and isPrivate often just means "board can see this, public
  // doesn't."
  //
  // What gates each attachment here is its own aiConsent, checked directly
  // rather than through the "has an aiSummary" proxy the other two loaders
  // use. That proxy holds because attachment-summary.ts only writes a
  // summary when consent was granted — but this review reads the document
  // text itself, so it asks the consent question in its own right.
  const attRows = await db.query.attachments.findMany({
    where: eq(attachmentsTable.agendaItemId, agendaItemId),
    orderBy: [asc(attachmentsTable.sortOrder)],
  });

  const attachments: LearningReviewAttachment[] = [];
  let budget = MAX_TOTAL_ATTACHMENT_CHARS;
  for (const row of attRows) {
    if (budget <= 0) break;
    if (!row.aiConsent) continue;
    const ref = fileRef(row);
    if (ref?.kind !== "drive" && ref?.kind !== "hosted") continue;
    try {
      const buffer = await getFileBuffer(ref, tenantId);
      // extractTextFromFile redacts PII and fails closed if it can't — a
      // throw here is caught below and costs one attachment, not the review.
      const text = await extractTextFromFile(buffer, row.mimeType, row.fileName, {
        maxChars: Math.min(DEFAULT_FULL_EXTRACT_CHARS, budget),
        maxPages: DEFAULT_PDF_SUMMARY_PAGES,
      });
      if (!text) continue;
      attachments.push({ fileName: row.fileName, text });
      budget -= text.length;
    } catch (err) {
      console.error(
        `[learning-review-workflow] could not read attachment ${row.id}, continuing without it:`,
        err
      );
    }
  }

  // The district's own statement of what it is trying to achieve, when it has
  // given that role to a Library document. Read whole rather than retrieved
  // against: a strategic plan is short, and "which goal does this item
  // advance" is a question about the whole document, not a passage in it.
  let learningPlanText: string | null = null;
  let learningPlanDocument: { id: string; title: string } | null = null;
  const [plan] = await db
    .select({ id: policyDocumentsTable.id, title: policyDocumentsTable.title })
    .from(policyDocumentsTable)
    .where(eq(policyDocumentsTable.role, "LEARNING_PLAN"))
    .limit(1);
  if (plan) {
    const chunks = await db.query.policyChunks.findMany({
      where: eq(policyChunksTable.documentId, plan.id),
      orderBy: [asc(policyChunksTable.chunkIndex)],
      columns: { chunkText: true },
    });
    if (chunks.length > 0) {
      learningPlanText = chunks.map((c) => c.chunkText).join("\n\n");
      learningPlanDocument = plan;
    }
  }

  return {
    title: item.title,
    description: item.description ?? "",
    recommendedAction: item.recommendedAction ?? "",
    attachments,
    learningPlanText,
    learningPlanDocument,
  };
}

// ── Step: generate + save ─────────────────────────────────────

async function generateAndSave(
  item: ItemForLearningReview,
  agendaItemId: string,
  disclosureRowId: string | null,
  tenantId: string
): Promise<StoredLearningReviewContent | null> {
  "use step";

  const result = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generateItemLearningReview(
          item.title,
          item.description,
          item.recommendedAction,
          item.attachments,
          item.learningPlanText,
          tenantId
        )
      ),
    (dispatch: AiDispatch | null) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );

  if (!result) {
    console.error(`[learning-review-workflow] Model returned nothing usable for item ${agendaItemId}`);
    return null;
  }

  const content: StoredLearningReviewContent = {
    model: result.model,
    text: sanitizeRichTextForStorage(plainTextToParagraphHtml(result.text)),
    source: item.learningPlanDocument
      ? { documentId: item.learningPlanDocument.id, documentTitle: item.learningPlanDocument.title }
      : null,
  };

  const db = await getTenantDb(tenantId);
  await db
    .insert(agendaItemReviewsTable)
    .values({
      agendaItemId,
      kind: "LEARNING",
      content,
      generatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [agendaItemReviewsTable.agendaItemId, agendaItemReviewsTable.kind],
      set: { content, generatedAt: new Date(), updatedAt: new Date() },
    });

  return content;
}

// ── Steps: job status bookkeeping (same shape as legal-review.ts) ──

async function markJobProcessing(jobId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "PROCESSING", startedAt: new Date() })
    .where(eq(jobsTable.id, jobId));
}

async function markJobCompleted(jobId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "COMPLETED", completedAt: new Date() })
    .where(eq(jobsTable.id, jobId));
}

async function markJobFailed(jobId: string, tenantId: string, errorMessage: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(jobsTable)
    .set({ status: "FAILED", completedAt: new Date(), errorMessage })
    .where(eq(jobsTable.id, jobId));
}

// ── Orchestrator ─────────────────────────────────────────────

export async function learningReviewWorkflow(payload: LearningReviewPayload): Promise<void> {
  "use workflow";
  const { agendaItemId, tenantId, jobId, disclosureRowId } = payload;

  // Inside the try, deliberately. This used to sit above it, which meant
  // any failure in the very first step — or anything thrown before the
  // try was entered — left the job at PENDING with no error attached.
  // Nothing in this app ever times a job out, and the client polls a
  // PENDING job forever, so that combination is an eternal spinner the
  // user cannot distinguish from slow work.
  try {
    await markJobProcessing(jobId, tenantId);
    const item = await loadItemForLearningReview(agendaItemId, tenantId);
    const content = await generateAndSave(item, agendaItemId, disclosureRowId, tenantId);
    if (!content) {
      await markJobFailed(
        jobId,
        tenantId,
        "The model did not return a usable review — there may not be enough in this item to evaluate. Please try again."
      );
      return;
    }
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[learning-review-workflow] job ${jobId} failed:`, err);
    await markJobFailed(jobId, tenantId, message);
  }
}
