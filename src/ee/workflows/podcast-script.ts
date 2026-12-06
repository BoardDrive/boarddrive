import { getTenantDb } from "@/lib/db/tenant-db";
import {
  meetings as meetingsTable,
  sections as sectionsTable,
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  jobs as jobsTable,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { generatePodcastScript } from "@/ee/ai";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import type { SummarySection } from "@/ee/ai";
import {
  aiVisibleSections,
  aiVisibleItems,
  recordAiSend,
  stampAiSend,
  type AiActor,
} from "@/lib/ai-privacy";
import { redactBoardItem, redactBoardTexts, STAFF_NOTE_LABEL } from "@/lib/board-context";
import {
  PODCAST_SPEAKERS,
  type PodcastLine,
  type PodcastScript,
  type PodcastSpeaker,
} from "@/lib/podcast-types";

export interface PodcastScriptPayload {
  meetingId: string;
  tenantId: string;
  /** jobs.id row to update as this workflow progresses — see markJob* below. */
  jobId: string;
  /** Who asked for the script, for the disclosure row. */
  actor?: AiActor | null;
}

/** Fewer lines than this and the model almost certainly returned a stub. */
const MIN_LINES = 4;

// ── Step: load meeting + agenda as podcast context ───────────

interface MeetingForPodcast {
  /**
   * The disclosure row written when this meeting's content was gathered, so
   * the generate step can stamp the model onto it. Carried on the step's
   * RETURN VALUE rather than held in a variable: the two are separate durable
   * steps, and a step can resume in a fresh invocation with nothing in memory
   * from the last one. A journaled string id survives that; ambient state does
   * not — the same rule the tenant DB handle and the AI usage context follow.
   *
   * Null when the audit write failed, which `stampAiSend` treats as a no-op.
   */
  disclosureRowId: string | null;
  id: string;
  title: string;
  date: string;
  type: string;
  sections: SummarySection[];
}

async function loadMeetingForPodcast(
  meetingId: string,
  tenantId: string,
  actor: AiActor | null
): Promise<MeetingForPodcast> {
  "use step";
  // Durable step: resolve the tenant DB explicitly — ambient request context
  // can't be trusted across step suspension.
  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { id: true, title: true, date: true, type: true },
  });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found in tenant ${tenantId}`);

  // Closed session never reaches the podcast host. A podcast built out of a
  // discipline or personnel section would be a serious disclosure even though
  // its audience is the board and administrators, and tagging the section `[PRIVATE]` in the prompt
  // (which is what used to happen) is not a control — see src/lib/ai-privacy.ts.
  const sectionRows = aiVisibleSections(
    await db.query.sections.findMany({
      where: eq(sectionsTable.meetingId, meetingId),
      orderBy: [asc(sectionsTable.sortOrder)],
    })
  );

  // The meeting's and each section's title are free text too — a section can be
  // named for a person — so they go through the same redaction as the items.
  const [safeMeetingTitle, ...safeSectionTitles] = await runWithAiUsageContext(
    { tenantId, trigger: "workflow" },
    () => redactBoardTexts([meeting.title, ...sectionRows.map((s) => s.title)], tenantId)
  );

  const sections: SummarySection[] = await Promise.all(
    sectionRows.map(async (s, n) => {
      const itemRows = aiVisibleItems(
        await db.query.agendaItems.findMany({
          where: eq(agendaItemsTable.sectionId, s.id),
          orderBy: [asc(agendaItemsTable.sortOrder)],
        })
      );

      const items = await Promise.all(
        itemRows.map(async (i) => {
          const attRows = await db.query.attachments.findMany({
            where: eq(attachmentsTable.agendaItemId, i.id),
            orderBy: [asc(attachmentsTable.sortOrder)],
          });

          // Built by the same function as every other board tool, so the hosts
          // are told the same thing about an item the item summary and the phone
          // briefing are: redacted, with the Private note and every attachment
          // (private ones too — the board can open them) that has something to
          // say. The board summary rides along as the item's own digest.
          //
          // The Private note goes in as a labeled aside, not spliced into the
          // description: it is written as an internal note rather than as
          // narration, which is why this read used to skip it, and the label is
          // what keeps it background instead of script.
          const ctx = await runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
            redactBoardItem(
              {
                title: i.title,
                description: i.description,
                recommendedAction: i.recommendedAction,
                privateNote: i.aiSummary,
                boardSummary: i.itemSummary,
                attachments: attRows,
              },
              tenantId
            )
          );
          const description = [
            ctx.description,
            ctx.privateNote ? `${STAFF_NOTE_LABEL}: ${ctx.privateNote}` : "",
            ctx.boardSummary ? `Summary: ${ctx.boardSummary}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");

          return {
            id: i.id,
            title: ctx.title,
            description,
            recommendedAction: ctx.recommendedAction,
            recommendedActionType: i.recommendedActionType ?? undefined,
            attachments: ctx.attachments.map((a) => ({
              fileName: a.fileName,
              content: [a.description, a.summary].filter(Boolean).join(" — ") || undefined,
            })),
          };
        })
      );

      // Everything private was filtered above, so what remains is public by
      // construction — don't re-assert the row's flag and invite drift.
      return { title: safeSectionTitles[n], isPrivate: false, items };
    })
  );

  const disclosureRowId = await recordAiSend({
    meetingId,
    tenantId,
    actorUserId: actor?.userId ?? null,
    actorLabel: actor?.label ?? null,
    detail:
      "Podcast script generated from open-session agenda content (board audience: includes Private notes, board summaries and board-only attachments, redacted)",
  });

  return { ...meeting, title: safeMeetingTitle, disclosureRowId, sections };
}

// ── Step: normalize model output ─────────────────────────────

/** Drop lines with an unknown speaker or empty text before they reach the editor. */
function normalizeLines(raw: { speaker: string; text: string }[]): PodcastLine[] {
  return raw
    .filter(
      (l) =>
        PODCAST_SPEAKERS.includes(l.speaker as PodcastSpeaker) &&
        typeof l.text === "string" &&
        l.text.trim().length > 0
    )
    .map((l) => ({ speaker: l.speaker as PodcastSpeaker, text: l.text.trim() }));
}

// ── Step: generate + save ────────────────────────────────────

async function generateAndSave(
  meeting: MeetingForPodcast,
  tenantId: string
): Promise<PodcastScript | null> {
  "use step";
  // tenantId is required here, not optional: a durable step has no request
  // context, so without it getPrompt() silently served the built-in default
  // instead of the district's customized podcast prompt.
  // Dispatch tracking wraps the same call the usage context does, and for the
  // same reason: this is where the model is chosen, so this is the only place
  // that can say which one the agenda content actually went to.
  // Stamped in a finally, so a run that reached the vendor and then failed —
  // or came back too short to use — still records the model it reached.
  const result = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
        generatePodcastScript(
          meeting.title,
          meeting.date,
          meeting.type,
          meeting.sections,
          tenantId
        )
      ),
    (dispatch) => stampAiSend(meeting.disclosureRowId, dispatch, tenantId)
  );

  if (!result) {
    console.error(`[podcast-script-workflow] No script returned for ${meeting.id}`);
    return null;
  }

  const lines = normalizeLines(result);
  if (lines.length < MIN_LINES) {
    console.error(
      `[podcast-script-workflow] Script too short after normalization for ${meeting.id} (${lines.length} lines)`
    );
    return null;
  }

  const script: PodcastScript = {
    version: 1,
    lines,
    generatedAt: new Date().toISOString(),
    editedAt: null,
  };

  const db = await getTenantDb(tenantId);
  await db
    .update(meetingsTable)
    .set({ podcastScript: JSON.stringify(script), updatedAt: new Date() })
    .where(eq(meetingsTable.id, meeting.id));

  console.log(
    `[podcast-script-workflow] Script saved for ${meeting.id} (${lines.length} lines)`
  );

  return script;
}

// ── Steps: job status bookkeeping ─────────────────────────────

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
// Started fire-and-forget via start() from the podcast-script API route, so
// this runs independently of the HTTP request that triggered it — it keeps
// going even if the browser tab that started it is closed. Progress is
// surfaced to the client by polling the jobs row this workflow updates.

export async function podcastScriptWorkflow(payload: PodcastScriptPayload): Promise<void> {
  "use workflow";
  const { meetingId, tenantId, jobId, actor } = payload;

  await markJobProcessing(jobId, tenantId);
  try {
    const meeting = await loadMeetingForPodcast(meetingId, tenantId, actor ?? null);
    const script = await generateAndSave(meeting, tenantId);
    if (!script) {
      await markJobFailed(jobId, tenantId, "Could not generate a podcast script. Please try again.");
      return;
    }
    await markJobCompleted(jobId, tenantId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markJobFailed(jobId, tenantId, message);
  }
}
