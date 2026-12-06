import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  agendaItemReviews as agendaItemReviewsTable,
  jobs as jobsTable,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { generateItemBoardQuestions, extractTextFromFile } from "@/ee/ai";
import type { BoardQuestionsAttachment } from "@/ee/ai";
import { trackAiDispatch, type AiDispatch } from "@/ee/ai/dispatch";
import { stampAiSend } from "@/lib/ai-privacy";
import { plainTextToParagraphHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { fileRef } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";
import { DEFAULT_FULL_EXTRACT_CHARS, DEFAULT_PDF_SUMMARY_PAGES } from "@/lib/constants";

export interface BoardQuestionsReviewPayload {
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

/** What's stored in agendaItemReviews.content (jsonb) for kind = QUESTIONS. */
export interface StoredBoardQuestionsReviewContent {
  /**
   * Single model, like LEARNING and unlike LEGAL and CONTRACT — see
   * generateItemBoardQuestions for why this lens doesn't earn a second
   * opinion. The client normalizes both shapes before rendering.
   */
  model: string;
  text: string;
  // No `source`: this lens grounds on nothing but the item and its
  // attachments, so there is no Library document to cite and the client's
  // Sources pill row stays empty for this kind.
}

/**
 * Total extracted attachment characters handed to one review. Each file is
 * already capped at DEFAULT_FULL_EXTRACT_CHARS (~10 pages); this bounds a
 * board packet with twenty of them, same budget as learning-review.ts.
 */
const MAX_TOTAL_ATTACHMENT_CHARS = 120_000;

// ── Step: load the item and its attachment text ───────────────

interface ItemForBoardQuestions {
  title: string;
  description: string;
  recommendedAction: string;
  attachments: BoardQuestionsAttachment[];
}

async function loadItemForBoardQuestions(
  agendaItemId: string,
  tenantId: string
): Promise<ItemForBoardQuestions> {
  "use step";
  const db = await getTenantDb(tenantId);
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, agendaItemId),
  });
  if (!item) throw new Error(`Agenda item ${agendaItemId} not found in tenant ${tenantId}`);

  // Deliberately NOT filtered through aiVisibleAttachments() — same carve-out
  // as the Legal, Contract and Learning loaders, for the reason documented on
  // that function in ai-privacy.ts: a targeted review's audience is already
  // the board, and isPrivate often just means "board can see this, public
  // doesn't."
  //
  // What gates each attachment here is its own aiConsent, checked directly
  // rather than through the "has an aiSummary" proxy the Legal and Contract
  // loaders use — same reasoning as learning-review.ts, and it matters more
  // here: the whole finding is "the packet does not answer this", and an
  // attachment silently dropped from the packet would manufacture that gap.
  const attRows = await db.query.attachments.findMany({
    where: eq(attachmentsTable.agendaItemId, agendaItemId),
    orderBy: [asc(attachmentsTable.sortOrder)],
  });

  const attachments: BoardQuestionsAttachment[] = [];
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
        `[board-questions-review-workflow] could not read attachment ${row.id}, continuing without it:`,
        err
      );
    }
  }

  return {
    title: item.title,
    description: item.description ?? "",
    recommendedAction: item.recommendedAction ?? "",
    attachments,
  };
}

// ── Step: generate + save ─────────────────────────────────────

async function generateAndSave(
  item: ItemForBoardQuestions,
  agendaItemId: string,
  disclosureRowId: string | null,
  tenantId: string
): Promise<StoredBoardQuestionsReviewContent | null> {
  "use step";

  const result = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generateItemBoardQuestions(
          item.title,
          item.description,
          item.recommendedAction,
          item.attachments,
          tenantId
        )
      ),
    (dispatch: AiDispatch | null) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );

  if (!result) {
    console.error(
      `[board-questions-review-workflow] Model returned nothing usable for item ${agendaItemId}`
    );
    return null;
  }

  const content: StoredBoardQuestionsReviewContent = {
    model: result.model,
    text: sanitizeRichTextForStorage(plainTextToParagraphHtml(result.text)),
  };

  const db = await getTenantDb(tenantId);
  await db
    .insert(agendaItemReviewsTable)
    .values({
      agendaItemId,
      kind: "QUESTIONS",
      content,
      generatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [agendaItemReviewsTable.agendaItemId, agendaItemReviewsTable.kind],
      set: { content, generatedAt: new Date(), updatedAt: new Date() },
    });

  return content;
}

// ── Steps: job status bookkeeping (same shape as learning-review.ts) ──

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

export async function boardQuestionsReviewWorkflow(
  payload: BoardQuestionsReviewPayload
): Promise<void> {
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
    const item = await loadItemForBoardQuestions(agendaItemId, tenantId);
    const content = await generateAndSave(item, agendaItemId, disclosureRowId, tenantId);
    if (!content) {
      await markJobFailed(
        jobId,
        tenantId,
        "The model did not return a usable review — there may not be enough in this item to ask real questions about. Please try again."
      );
      return;
    }
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[board-questions-review-workflow] job ${jobId} failed:`, err);
    await markJobFailed(jobId, tenantId, message);
  }
}
