import { getTenantDb } from "@/lib/db/tenant-db";
import {
  meetings as meetingsTable,
  sections as sectionsTable,
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  jobs as jobsTable,
} from "@/lib/db/schema";
import { and, asc, eq } from "drizzle-orm";
import { generateItemSummary } from "@/ee/ai";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { consumeAiQuota } from "@/lib/ai-quota";
import { recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import { redactBoardItem } from "@/lib/board-context";
import { hasStoredBytes } from "@/lib/storage/file-ref";
import { countWords, recommendForSummary } from "@/lib/summary-recommendation";
import { bulletedTextToHtml, sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { parsePodcastScript } from "@/lib/podcast-types";
import { BOARD_PREP_STEPS } from "@/lib/board-prep-state";
import { attachmentSummaryWorkflow, type AttachmentSummaryPayload } from "./attachment-summary";
import { meetingSummaryWorkflow } from "./meeting-summary";
import { podcastScriptWorkflow } from "./podcast-script";
import { podcastAudioWorkflow } from "./podcast-audio";

/**
 * Everything publishing a meeting prepares for the board, in dependency order:
 *
 *   1. attachment summaries — any consented attachment still without one
 *   2. item summaries       — built FROM the attachment summaries, so after 1
 *   3. Board Summary PDF    — rendered from the item summaries, then shown to
 *                             the board (aiSummaryVisibleToBoard)
 *   4. podcast              — the script reads item summaries too; then audio,
 *                             then shown to the board (podcastAudioVisibleToBoard)
 *
 * Each stage runs only when the publish route found its capability enabled for
 * the district (the booleans on the payload), and each only fills gaps: an
 * attachment or item that already has a summary, or a meeting that already
 * has a script or audio, is left exactly as a person left it. Re-publishing is
 * therefore cheap and never overwrites edited work.
 *
 * The existing workflows are awaited directly rather than start()ed, which
 * flattens their steps into this run — so "after" really means after, instead
 * of racing four background jobs against each other.
 *
 * Every model call is charged to the district's daily AI allowance first, the
 * same allowance the manual tools draw from. Hitting the cap stops the
 * remaining AI stages; nothing already written is undone.
 */
export interface MeetingPublishPayload {
  meetingId: string;
  tenantId: string;
  /** Who published — recorded on the disclosure rows for the item summaries. */
  actorUserId: string | null;
  actorLabel: string | null;
  attachmentSummaries: boolean;
  itemSummaries: boolean;
  podcast: boolean;
  /**
   * Flip the board's access switches once each piece exists. True from
   * publish; false from Notify Board's "Generate missing summaries", where the
   * send itself shares whatever it links or attaches.
   */
  shareWithBoard: boolean;
  /**
   * Per-piece overrides of `shareWithBoard`, from the Publish dialog's Board
   * access switches. Unset means follow `shareWithBoard`. Generation is not
   * affected — a piece switched off is still written, just not shown.
   */
  shareSummary?: boolean;
  sharePodcast?: boolean;
  /**
   * The `jobs` row (type SUMMARY, created by the caller so the UI sees the run
   * before the first step does) this run reports into. Its `step` names the
   * phase — "summaries", then "podcast" — and it completes when the whole run
   * does, so "is anything still being prepared?" is one row. Null runs untracked.
   */
  jobId: string | null;
}

/** How many attachment summaries run at once. */
const ATTACHMENT_BATCH = 4;

/** Whether a TipTap HTML value (or plain text) has any real content in it. */
function hasText(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().length > 0;
}

// ── Step: AI allowance ───────────────────────────────────────

async function chargeAiQuota(tenantId: string): Promise<boolean> {
  "use step";
  const { allowed, limit } = await consumeAiQuota(tenantId);
  if (!allowed) {
    console.log(
      `[meeting-publish-workflow] Daily AI limit (${limit}) reached for ${tenantId} — skipping remaining AI work`
    );
  }
  return allowed;
}

// ── Step: attachments still missing a summary ────────────────

async function findAttachmentsToSummarize(
  meetingId: string,
  tenantId: string,
  actorUserId: string | null,
  actorLabel: string | null
): Promise<AttachmentSummaryPayload[]> {
  "use step";
  const db = await getTenantDb(tenantId);
  const rows = await db
    .select({
      id: attachmentsTable.id,
      fileName: attachmentsTable.fileName,
      mimeType: attachmentsTable.mimeType,
      driveFileId: attachmentsTable.driveFileId,
      storageKey: attachmentsTable.storageKey,
      storageProvider: attachmentsTable.storageProvider,
      htmlContent: attachmentsTable.htmlContent,
      url: attachmentsTable.url,
      aiConsent: attachmentsTable.aiConsent,
      aiSummary: attachmentsTable.aiSummary,
      itemTitle: agendaItemsTable.title,
      agendaItemId: attachmentsTable.agendaItemId,
    })
    .from(attachmentsTable)
    .innerJoin(agendaItemsTable, eq(attachmentsTable.agendaItemId, agendaItemsTable.id))
    .innerJoin(sectionsTable, eq(agendaItemsTable.sectionId, sectionsTable.id))
    .where(eq(sectionsTable.meetingId, meetingId))
    .orderBy(asc(sectionsTable.sortOrder), asc(agendaItemsTable.sortOrder), asc(attachmentsTable.sortOrder));

  // aiConsent is the decision the uploader (or an administrator overriding for
  // closed session) made at upload, and it is the same gate the upload path
  // starts this summary on — publishing does not widen it. Links and pasted
  // HTML have no bytes for the summarizer to read.
  return rows
    .filter((r) => r.aiConsent && !hasText(r.aiSummary) && hasStoredBytes(r))
    .map((r) => ({
      attachmentId: r.id,
      mimeType: r.mimeType,
      fileName: r.fileName,
      itemTitle: r.itemTitle,
      tenantId,
      // This run sends the document text to the model, so it logs the send under
      // the person who published — a summary made at publish used to leave no
      // row of its own.
      disclosure: {
        meetingId,
        agendaItemId: r.agendaItemId,
        actor: actorUserId ? { userId: actorUserId, label: actorLabel ?? actorUserId } : null,
        detail: "AI attachment summary generated on publish from a consented attachment",
      },
    }));
}

// ── Step: items still missing a board summary ────────────────

async function findItemsToSummarize(meetingId: string, tenantId: string): Promise<string[]> {
  "use step";
  const db = await getTenantDb(tenantId);
  const sectionRows = await db.query.sections.findMany({
    where: eq(sectionsTable.meetingId, meetingId),
    orderBy: [asc(sectionsTable.sortOrder)],
    columns: { id: true, isPrivate: true },
    with: {
      items: {
        orderBy: [asc(agendaItemsTable.sortOrder)],
        columns: {
          id: true,
          isPrivate: true,
          itemSummary: true,
          recommendedActionType: true,
          description: true,
          aiSummary: true,
        },
        with: { attachments: { columns: { id: true } } },
      },
    },
  });

  // Closed session is skipped outright: sending it needs an administrator's
  // explicit, logged override (see the generate-summary route), and clicking
  // Publish is not that. Same "recommended" rule as Summary Maker, so
  // procedural items (roll call, items with nothing attached) are not padded
  // out with a summary of their title.
  return sectionRows
    .filter((s) => !s.isPrivate)
    .flatMap((s) => s.items)
    .filter(
      (i) =>
        !i.isPrivate &&
        !hasText(i.itemSummary) &&
        recommendForSummary({
          attachmentCount: i.attachments.length,
          recommendedActionType: i.recommendedActionType,
          descriptionWords: countWords(i.description),
          privateNoteWords: countWords(i.aiSummary),
        })
    )
    .map((i) => i.id);
}

// ── Step: generate + save one item summary ───────────────────

async function summarizeItem(
  itemId: string,
  meetingId: string,
  tenantId: string,
  actorUserId: string | null,
  actorLabel: string | null
): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, itemId),
    with: {
      section: { columns: { isPrivate: true, meetingId: true } },
      attachments: { orderBy: [asc(attachmentsTable.sortOrder)] },
    },
  });
  // Re-checked here rather than trusted from the listing step: this step can
  // retry minutes later, after someone made the item private, moved it, or
  // wrote a summary by hand.
  if (!item || item.section.meetingId !== meetingId) return;
  if (item.isPrivate || item.section.isPrivate) return;
  if (hasText(item.itemSummary)) return;

  // Redacted before the disclosure row is written, inside the usage context:
  // the name pass reads this tenant's roster, and a durable step has no request
  // headers to find the tenant from. A throw here leaves no row for a send that
  // never happened; the caller's per-item catch leaves the item for Summary Maker.
  const boardItem = await runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
    redactBoardItem(
      {
        title: item.title,
        description: item.description,
        recommendedAction: item.recommendedAction,
        privateNote: item.aiSummary,
        attachments: item.attachments,
      },
      tenantId
    )
  );

  const disclosureRowId = await recordAiSend({
    meetingId,
    agendaItemId: itemId,
    actorUserId,
    actorLabel,
    detail:
      "AI board summary generated on publish from open-session agenda content (board audience: includes the Private note and board-only attachments, redacted)",
    tenantId,
  });
  const isDecisionItem =
    item.recommendedActionType === "MOTION" && item.recommendedAction.trim().length > 0;

  const summary = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generateItemSummary(boardItem, isDecisionItem, undefined, tenantId)
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, tenantId)
  );

  if (!summary || summary.trim() === "SKIP") {
    console.log(`[meeting-publish-workflow] Not enough content to summarize item ${itemId}`);
    return;
  }

  const now = new Date();
  await db
    .update(agendaItemsTable)
    .set({
      itemSummary: sanitizeRichTextForStorage(bulletedTextToHtml(summary.trim())),
      itemSummaryAt: now,
      updatedAt: now,
    })
    .where(eq(agendaItemsTable.id, itemId));
}

// ── Step: share the Board Summary once it has content ────────

async function showSummaryToBoard(meetingId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  const summarized = await db
    .select({ itemSummary: agendaItemsTable.itemSummary })
    .from(agendaItemsTable)
    .innerJoin(sectionsTable, eq(agendaItemsTable.sectionId, sectionsTable.id))
    .where(eq(sectionsTable.meetingId, meetingId));
  // An empty document is not worth a board member's click.
  if (!summarized.some((r) => hasText(r.itemSummary))) return;
  await db
    .update(meetingsTable)
    .set({ aiSummaryVisibleToBoard: true, updatedAt: new Date() })
    .where(and(eq(meetingsTable.id, meetingId), eq(meetingsTable.status, "PUBLISHED")));
}

// ── Steps: podcast ───────────────────────────────────────────

async function podcastState(
  meetingId: string,
  tenantId: string
): Promise<{ hasScript: boolean; hasAudio: boolean }> {
  "use step";
  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { podcastScript: true, podcastAudioDriveId: true },
  });
  const script = parsePodcastScript(meeting?.podcastScript ?? null);
  return {
    hasScript: Boolean(script && script.lines.length > 0),
    hasAudio: Boolean(meeting?.podcastAudioDriveId),
  };
}

/** A jobs row, so the Podcast Maker shows this run's progress like its own. */
async function createPodcastJob(
  meetingId: string,
  tenantId: string,
  step: "script" | "audio"
): Promise<string> {
  "use step";
  const db = await getTenantDb(tenantId);
  const [job] = await db
    .insert(jobsTable)
    .values({ meetingId, type: "PODCAST", step, status: "PENDING", payload: JSON.stringify({}) })
    .returning({ id: jobsTable.id });
  return job.id;
}

async function showPodcastToBoard(meetingId: string, tenantId: string): Promise<void> {
  "use step";
  const db = await getTenantDb(tenantId);
  await db
    .update(meetingsTable)
    .set({ podcastAudioVisibleToBoard: true, updatedAt: new Date() })
    .where(and(eq(meetingsTable.id, meetingId), eq(meetingsTable.status, "PUBLISHED")));
}

// ── Steps: job bookkeeping ───────────────────────────────────

async function markJob(
  jobId: string | null,
  tenantId: string,
  update: { status: "PROCESSING" | "COMPLETED" | "FAILED"; step?: string; errorMessage?: string }
): Promise<void> {
  "use step";
  if (!jobId) return;
  const db = await getTenantDb(tenantId);
  const now = new Date();
  await db
    .update(jobsTable)
    .set({
      status: update.status,
      ...(update.step ? { step: update.step } : {}),
      ...(update.status === "PROCESSING" && update.step === BOARD_PREP_STEPS.summaries
        ? { startedAt: now }
        : {}),
      ...(update.status !== "PROCESSING" ? { completedAt: now } : {}),
      ...(update.errorMessage ? { errorMessage: update.errorMessage } : {}),
    })
    .where(eq(jobsTable.id, jobId));
}

// ── Orchestrator ─────────────────────────────────────────────

export async function meetingPublishWorkflow(payload: MeetingPublishPayload): Promise<void> {
  "use workflow";
  const { tenantId, jobId } = payload;
  await markJob(jobId, tenantId, { status: "PROCESSING", step: BOARD_PREP_STEPS.summaries });
  try {
    await runBoardPrep(payload);
    await markJob(jobId, tenantId, { status: "COMPLETED" });
  } catch (err) {
    // Every stage swallows its own per-item failures, so reaching here means
    // something structural broke. Close the row either way: a job left
    // PROCESSING would hold Notify Board's summary box locked.
    await markJob(jobId, tenantId, {
      status: "FAILED",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

async function runBoardPrep(payload: MeetingPublishPayload): Promise<void> {
  const { meetingId, tenantId, actorUserId, actorLabel, jobId } = payload;

  // Once the allowance says no, nothing further is charged or attempted.
  let quotaLeft = true;
  const charge = async (): Promise<boolean> => {
    if (quotaLeft) quotaLeft = await chargeAiQuota(tenantId);
    return quotaLeft;
  };

  // 1. Attachment summaries. A failure on one file (unreadable scan, model
  // error) must not stop the rest, or the item summaries after it.
  if (payload.attachmentSummaries) {
    const targets = await findAttachmentsToSummarize(meetingId, tenantId, actorUserId, actorLabel);
    for (let i = 0; i < targets.length && quotaLeft; i += ATTACHMENT_BATCH) {
      const batch: AttachmentSummaryPayload[] = [];
      for (const target of targets.slice(i, i + ATTACHMENT_BATCH)) {
        if (!(await charge())) break;
        batch.push(target);
      }
      await Promise.all(
        batch.map(async (target) => {
          try {
            await attachmentSummaryWorkflow(target);
          } catch {
            // Logged by the step that failed; this attachment keeps no summary.
          }
        })
      );
    }
  }

  // 2 + 3. Item summaries, then the Board Summary built from them.
  if (payload.itemSummaries) {
    const itemIds = quotaLeft ? await findItemsToSummarize(meetingId, tenantId) : [];
    for (const itemId of itemIds) {
      if (!(await charge())) break;
      try {
        await summarizeItem(itemId, meetingId, tenantId, actorUserId, actorLabel);
      } catch {
        // Logged by the step; the item is left for Summary Maker.
      }
    }
    // Neither of these calls a model, so they run whatever the allowance says:
    // summaries written before the cap was hit are still worth sharing.
    try {
      await meetingSummaryWorkflow({ meetingId, tenantId });
    } catch {
      // The Drive archive copy is optional; the PDF route renders on demand.
    }
    if (payload.shareSummary ?? payload.shareWithBoard) await showSummaryToBoard(meetingId, tenantId);
  }

  // 4. Podcast. Existing script and audio are kept — a superuser may have
  // edited the script by hand, and regenerating would throw that away.
  if (payload.podcast) {
    await markJob(jobId, tenantId, { status: "PROCESSING", step: BOARD_PREP_STEPS.podcast });
    let state = await podcastState(meetingId, tenantId);
    if (!state.hasScript && (await charge())) {
      const jobId = await createPodcastJob(meetingId, tenantId, "script");
      await podcastScriptWorkflow({
        meetingId,
        tenantId,
        jobId,
        actor: actorUserId ? { userId: actorUserId, label: actorLabel ?? actorUserId } : null,
      });
      state = await podcastState(meetingId, tenantId);
    }
    if (state.hasScript && !state.hasAudio && (await charge())) {
      const jobId = await createPodcastJob(meetingId, tenantId, "audio");
      await podcastAudioWorkflow({ meetingId, tenantId, jobId });
      state = await podcastState(meetingId, tenantId);
    }
    if (state.hasAudio && (payload.sharePodcast ?? payload.shareWithBoard)) {
      await showPodcastToBoard(meetingId, tenantId);
    }
  }
}
