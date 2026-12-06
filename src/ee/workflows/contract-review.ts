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
import { generateItemContractReview } from "@/ee/ai";
import type { ContractChunkInput } from "@/ee/ai";
import { trackAiDispatch, type AiDispatch } from "@/ee/ai/dispatch";
import { truncate, EXCERPT_PREVIEW_CHARS, type PolicyCitation } from "@/ee/policies/answer";
import { stampAiSend, aiVisibleAttachmentsForTargetedReview } from "@/lib/ai-privacy";
import { plainTextToParagraphHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";

export interface ContractReviewPayload {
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

/**
 * What's stored in agendaItemReviews.content (jsonb) for kind = CONTRACT.
 *
 * Rows written before the review moved to one model hold `modelA`/`modelB`
 * instead of `model`/`text`; targeted-review-tabs.tsx renders both shapes.
 */
export interface StoredContractReviewContent {
  model: string;
  text: string;
  /**
   * The specific contract excerpts the model actually cited (see
   * ContractChunkInput / CONTRACT_META_MARKER in openai-compat.ts), for the
   * client's "Sources" pills — unlike Legal review's `sources`, this is NOT
   * "everything sent as grounding": the whole marked contract (188 chunks for
   * a typical CBA) is sent, and showing all of it as pills would be useless,
   * so this is filtered down to what the model says it actually drew on.
   * Empty when no contract was marked, or the model cited nothing.
   */
  sources: PolicyCitation[];
}

// ── Step: load the item + the flagged teacher contract ───────

interface ItemForContractReview {
  title: string;
  description: string;
  recommendedAction: string;
  attachmentSummaries: { fileName: string; summary: string }[];
  contractExcerpts: ContractChunkInput[];
  contractDocument: { id: string; title: string } | null;
}

async function loadItemForContractReview(
  agendaItemId: string,
  tenantId: string
): Promise<ItemForContractReview> {
  "use step";
  const db = await getTenantDb(tenantId);
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, agendaItemId),
  });
  if (!item) throw new Error(`Agenda item ${agendaItemId} not found in tenant ${tenantId}`);

  // Deliberately NOT filtered through aiVisibleAttachments() — same carve-out
  // as legal-review.ts's loader; see aiVisibleAttachmentsForTargetedReview in
  // ai-privacy.ts (shared with Legal review and, since 2026-09, Quality
  // Review) for the full reasoning. A targeted review's whole audience is
  // already the board, and isPrivate often just means "board can see this,
  // public doesn't" rather than closed session, so there is no audience left
  // to keep it from. Every attachment here still has to have its own
  // aiConsent.
  const attRows = await db.query.attachments.findMany({
    where: eq(attachmentsTable.agendaItemId, agendaItemId),
    orderBy: [asc(attachmentsTable.sortOrder)],
  });
  const attachmentSummaries = aiVisibleAttachmentsForTargetedReview(attRows).map((a) => ({
    fileName: a.fileName,
    summary: a.aiSummary!,
  }));

  // The teacher contract is one document a superuser picks by hand (Library
  // settings → "Mark as contract"), not a search corpus — so grounding here
  // is "read the whole thing", not retrieval. Its already-indexed chunks
  // (there is no separate full-text column; see run-policy-index.ts) are sent
  // to the model in reading order as numbered excerpts, so it can report back
  // which ones its review actually drew on — see generateDualItemContractReview.
  let contractExcerpts: ContractChunkInput[] = [];
  let contractDocument: { id: string; title: string } | null = null;
  const [contract] = await db
    .select({ id: policyDocumentsTable.id, title: policyDocumentsTable.title })
    .from(policyDocumentsTable)
    .where(eq(policyDocumentsTable.role, "TEACHER_CONTRACT"))
    .limit(1);
  if (contract) {
    const chunks = await db.query.policyChunks.findMany({
      where: eq(policyChunksTable.documentId, contract.id),
      orderBy: [asc(policyChunksTable.chunkIndex)],
      columns: { policyNumber: true, policyTitle: true, pageNumber: true, chunkText: true },
    });
    if (chunks.length > 0) {
      contractExcerpts = chunks;
      contractDocument = contract;
    }
  }

  return {
    title: item.title,
    description: item.description ?? "",
    recommendedAction: item.recommendedAction ?? "",
    attachmentSummaries,
    contractExcerpts,
    contractDocument,
  };
}

// ── Step: generate + save ─────────────────────────────────────

/**
 * The model's cited excerpt numbers, mapped back to real chunks and deduped,
 * in the contract's own reading order rather than citation order.
 */
function collectContractCitations(
  citedExcerpts: number[],
  excerpts: ContractChunkInput[],
  document: { id: string; title: string } | null
): PolicyCitation[] {
  if (!document) return [];
  const cited = new Set(citedExcerpts);
  const citations: PolicyCitation[] = [];
  for (let i = 0; i < excerpts.length; i++) {
    if (!cited.has(i + 1)) continue;
    const x = excerpts[i];
    citations.push({
      documentId: document.id,
      documentTitle: document.title,
      policyNumber: x.policyNumber,
      policyTitle: x.policyTitle,
      pageNumber: x.pageNumber,
      excerpt: truncate(x.chunkText, EXCERPT_PREVIEW_CHARS),
    });
  }
  return citations;
}

async function generateAndSave(
  item: ItemForContractReview,
  agendaItemId: string,
  disclosureRowId: string | null,
  tenantId: string
): Promise<StoredContractReviewContent | null> {
  "use step";

  const review = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generateItemContractReview(
          item.title,
          item.description,
          item.recommendedAction,
          item.attachmentSummaries,
          item.contractExcerpts,
          tenantId
        )
      ),
    (dispatch: AiDispatch | null) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );

  if (!review) {
    console.error(`[contract-review-workflow] The model returned no review for item ${agendaItemId}`);
    return null;
  }

  const content: StoredContractReviewContent = {
    model: review.model,
    text: sanitizeRichTextForStorage(plainTextToParagraphHtml(review.text)),
    sources: collectContractCitations(review.citedExcerpts, item.contractExcerpts, item.contractDocument),
  };

  const db = await getTenantDb(tenantId);
  await db
    .insert(agendaItemReviewsTable)
    .values({
      agendaItemId,
      kind: "CONTRACT",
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

export async function contractReviewWorkflow(payload: ContractReviewPayload): Promise<void> {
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
    const item = await loadItemForContractReview(agendaItemId, tenantId);
    const content = await generateAndSave(item, agendaItemId, disclosureRowId, tenantId);
    if (!content) {
      await markJobFailed(jobId, tenantId, "The model did not return a usable review. Please try again.");
      return;
    }
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[contract-review-workflow] job ${jobId} failed:`, err);
    await markJobFailed(jobId, tenantId, message);
  }
}
