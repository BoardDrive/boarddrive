import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  agendaItemReviews as agendaItemReviewsTable,
  policyDocuments as policyDocumentsTable,
  jobs as jobsTable,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { generateItemLegalReview } from "@/ee/ai";
import { trackAiDispatch, type AiDispatch } from "@/ee/ai/dispatch";
import { retrievePolicyChunks, expandToExcerpts } from "@/ee/policies/retriever";
import { policySearchConfigured } from "@/ee/policies/embedder";
import { truncate, EXCERPT_PREVIEW_CHARS, type PolicyCitation } from "@/ee/policies/answer";
import { stampAiSend, aiVisibleAttachmentsForTargetedReview } from "@/lib/ai-privacy";
import { plainTextToParagraphHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";

export interface LegalReviewPayload {
  agendaItemId: string;
  tenantId: string;
  /** jobs.id row to update as this workflow progresses. */
  jobId: string;
  /**
   * Disclosure row written by the route BEFORE starting this workflow — it
   * needs the requesting user's identity (and, for closed-session content,
   * their admin-override authorization), neither of which survives into a
   * durable step. This workflow only completes the row with the model(s)
   * that ended up dispatched; see stampAiSend.
   */
  disclosureRowId: string | null;
}

/**
 * What's stored in agendaItemReviews.content (jsonb) for kind = LEGAL.
 *
 * Rows written before the review moved to one model hold `modelA`/`modelB`
 * instead of `model`/`text`; targeted-review-tabs.tsx renders both shapes.
 */
export interface StoredLegalReviewContent {
  model: string;
  text: string;
  /**
   * Every policy excerpt handed to the model as grounding, for the
   * "Sources" pills under the review — not just the ones a model happened to
   * cite by number. Unlike the Policy Library's Ask feature (answer.ts),
   * this prompt is free prose with no "cited_excerpts" JSON to parse back
   * out, so there is nothing to filter to; showing everything that could
   * have grounded the flags is the honest option, and the excerpt count is
   * already bounded to 6 by the retrieval step above.
   */
  sources: PolicyCitation[];
}

// ── Step: load the item + grounding for the review ───────────

interface ItemForLegalReview {
  title: string;
  description: string;
  recommendedAction: string;
  attachmentSummaries: { fileName: string; summary: string }[];
  policyExcerpts: Awaited<ReturnType<typeof expandToExcerpts>>;
}

async function loadItemForLegalReview(
  agendaItemId: string,
  tenantId: string
): Promise<ItemForLegalReview> {
  "use step";
  const db = await getTenantDb(tenantId);
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, agendaItemId),
  });
  if (!item) throw new Error(`Agenda item ${agendaItemId} not found in tenant ${tenantId}`);

  // Deliberately NOT filtered through aiVisibleAttachments() here — see
  // aiVisibleAttachmentsForTargetedReview in ai-privacy.ts (shared with
  // Contract review and, since 2026-09, Quality Review) for the full
  // reasoning. Short version: a targeted review is a board-only tool already
  // (canEdit + admin-or-above + Pro), and isPrivate on an attachment often
  // just means "board can see this, public doesn't need to" rather than
  // closed session — so there is no audience this review needs to be kept
  // from. What still gates every attachment here is its own aiConsent.
  const attRows = await db.query.attachments.findMany({
    where: eq(attachmentsTable.agendaItemId, agendaItemId),
    orderBy: [asc(attachmentsTable.sortOrder)],
  });
  const attachmentSummaries = aiVisibleAttachmentsForTargetedReview(attRows).map((a) => ({
    fileName: a.fileName,
    summary: a.aiSummary!,
  }));

  // Best-effort retrieval grounding from the district's own Policy Library —
  // never blocks the review. See reviews/route.ts's original comment (moved
  // here along with the rest of the generation logic): an unconfigured or
  // empty Library just means no excerpts, which the prompt handles honestly.
  let policyExcerpts: Awaited<ReturnType<typeof expandToExcerpts>> = [];
  if (await policySearchConfigured()) {
    try {
      const [ready] = await db
        .select({ id: policyDocumentsTable.id })
        .from(policyDocumentsTable)
        .where(eq(policyDocumentsTable.status, "READY"))
        .limit(1);
      if (ready) {
        const question = [item.title, item.description, item.recommendedAction]
          .filter(Boolean)
          .join("\n");
        // Embedding + rerank both dispatch to the gateway ("policy-ask" tag,
        // same as the Library Ask feature) — without this wrapper their spend
        // has no ambient tenant to attribute to inside a durable step, and
        // silently drops out of the usage report instead of erroring.
        await runWithAiUsageContext({ tenantId, trigger: "workflow" }, async () => {
          const chunks = await retrievePolicyChunks(db, question, { limit: 6 });
          policyExcerpts = await expandToExcerpts(db, chunks);
        });
      }
    } catch (err) {
      console.error("[legal-review-workflow] policy retrieval failed, continuing without it:", err);
    }
  }

  return {
    title: item.title,
    description: item.description ?? "",
    recommendedAction: item.recommendedAction ?? "",
    attachmentSummaries,
    policyExcerpts,
  };
}

// ── Step: generate + save ─────────────────────────────────────

async function generateAndSave(
  item: ItemForLegalReview,
  agendaItemId: string,
  disclosureRowId: string | null,
  tenantId: string
): Promise<StoredLegalReviewContent | null> {
  "use step";

  const review = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generateItemLegalReview(
          item.title,
          item.description,
          item.recommendedAction,
          item.attachmentSummaries,
          item.policyExcerpts,
          tenantId
        )
      ),
    (dispatch: AiDispatch | null) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );

  if (!review) {
    console.error(`[legal-review-workflow] The model returned no review for item ${agendaItemId}`);
    return null;
  }

  const content: StoredLegalReviewContent = {
    model: review.model,
    text: sanitizeRichTextForStorage(plainTextToParagraphHtml(review.text)),
    sources: item.policyExcerpts.map(
      (ex): PolicyCitation => ({
        documentId: ex.document_id,
        documentTitle: ex.document_title,
        policyNumber: ex.policy_number,
        policyTitle: ex.policy_title,
        pageNumber: ex.page_number,
        excerpt: truncate(ex.text, EXCERPT_PREVIEW_CHARS),
      })
    ),
  };

  const db = await getTenantDb(tenantId);
  await db
    .insert(agendaItemReviewsTable)
    .values({
      agendaItemId,
      kind: "LEGAL",
      content,
      generatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [agendaItemReviewsTable.agendaItemId, agendaItemReviewsTable.kind],
      set: { content, generatedAt: new Date(), updatedAt: new Date() },
    });

  return content;
}

// ── Steps: job status bookkeeping (same shape as podcast-script.ts) ──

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
//
// Started fire-and-forget via start() from the reviews API route, so this
// keeps running even if the browser tab that started it is closed — the
// route returns 202 immediately and the client resumes polling the jobs row
// this workflow updates, whether that's seconds or a page-reload later.

export async function legalReviewWorkflow(payload: LegalReviewPayload): Promise<void> {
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
    const item = await loadItemForLegalReview(agendaItemId, tenantId);
    const content = await generateAndSave(item, agendaItemId, disclosureRowId, tenantId);
    if (!content) {
      await markJobFailed(jobId, tenantId, "The model did not return a usable review. Please try again.");
      return;
    }
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[legal-review-workflow] job ${jobId} failed:`, err);
    await markJobFailed(jobId, tenantId, message);
  }
}
