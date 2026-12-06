import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import {
  meetings as meetingsTable,
  sections as sectionsTable,
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  meetingFeedback as meetingFeedbackTable,
} from "@/lib/db/schema";
import { eq, asc, desc, lt, inArray } from "drizzle-orm";
import {
  generateMeetingFeedback,
  pickByMatchScores,
  PRIOR_MEETINGS_FOR_REVIEW,
  scoreSimilarMeetings,
} from "@/ee/ai";
import { meetingSimilarity, pickSimilarMeetings } from "@/ee/ai/similar-meetings";
import { itemFindingsFromRecheck, mergeItemRecheck } from "@/ee/ai/feedback-recheck";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import type {
  FeedbackAttachment,
  FeedbackFinding,
  FeedbackSection,
  MeetingFeedback,
  PriorMeetingContext,
} from "@/ee/ai";
import { recordAiSend, reviewAttachmentAccess, stampAiSend } from "@/lib/ai-privacy";

/** How many recent earlier meetings are scored for similarity. */
const SIMILARITY_POOL = 40;

export interface MeetingFeedbackPayload {
  meetingId: string;
  /** Tenant whose database holds the meeting. Required — durable/async
   *  work and long AI calls must not rely on request headers alone. */
  tenantId: string;
  /**
   * Who asked for the review, for the disclosure row. Optional only because a
   * durable caller may have no user; every route that starts a review has one.
   */
  actor?: { userId: string; label: string } | null;
}

export interface MeetingFeedbackResult {
  feedback: MeetingFeedback;
  model: string | null;
  generatedAt: Date;
}

// ── Step: load meeting + agenda for review ───────────────────

interface MeetingForFeedback {
  id: string;
  title: string;
  date: string;
  type: string;
  sections: FeedbackSection[];
  /** Earlier meetings, newest first, as precedent. No ids, files or motions. */
  prior: PriorMeetingContext[];
}

async function loadMeetingForFeedback(
  db: TenantDatabase,
  meetingId: string
): Promise<MeetingForFeedback> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { id: true, title: true, date: true, type: true },
  });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found`);

  // Deliberately NOT filtered through aiVisibleSections()/aiVisibleItems()
  // here — Quality Review is a targeted-review exception to ai-privacy.ts's
  // Rules 1 and 2 (see the module doc there), same tier as Legal/Contract's
  // attachment-level exception but wider: it reviews the whole meeting, so
  // there's no single item a person already has open to scope it to. What
  // makes that safe is the same reasoning Legal/Contract rely on — this is
  // already a board-only tool, gated on PLATFORM_ADMIN/SUPERUSER at
  // its own route (GET/POST /api/meetings/[id]/feedback) — so there is no
  // "public" a private-but-routine section or item needs keeping from here.
  // Attachments are the one place the general filter's replacement still
  // bites: reviewAttachmentAccess keeps the isPrivate check off (same
  // reasoning) but keeps the aiConsent gate on, so an attachment nobody
  // consented to send to the AI vendor has its name and description withheld
  // below — the review is still told it exists.
  const sectionRows = await db.query.sections.findMany({
    where: eq(sectionsTable.meetingId, meetingId),
    orderBy: [asc(sectionsTable.sortOrder)],
  });

  const sections: FeedbackSection[] = await Promise.all(
    sectionRows.map(async (s) => {
      const itemRows = await db.query.agendaItems.findMany({
        where: eq(agendaItemsTable.sectionId, s.id),
        orderBy: [asc(agendaItemsTable.sortOrder)],
      });
      const items = await Promise.all(
        itemRows.map(async (i) => {
          const attRows = await db.query.attachments.findMany({
            where: eq(attachmentsTable.agendaItemId, i.id),
            orderBy: [asc(attachmentsTable.sortOrder)],
          });
          return {
            id: i.id,
            title: i.title,
            description: i.description ?? "",
            recommendedAction: i.recommendedAction ?? "",
            isPrivate: i.isPrivate,
            aiSummary: i.aiSummary ?? null,
            itemSummary: i.itemSummary ?? null,
            // Classified, not filtered: an attachment nobody consented to
            // send still EXISTS, and the review must be told so or it reports
            // the item as having no supporting material. Only the name and
            // description are held back — see reviewAttachmentAccess.
            attachments: attRows.map((a): FeedbackAttachment =>
              reviewAttachmentAccess(a) === "shared"
                ? {
                    access: "shared",
                    fileName: a.fileName,
                    description: a.description ?? null,
                    aiSummary: a.aiSummary ?? null,
                  }
                : { access: "withheld", hasDescription: !!a.description?.trim() }
            ),
          };
        })
      );
      return {
        id: s.id,
        title: s.title,
        isPrivate: s.isPrivate,
        items,
      };
    })
  );

  const prior = await loadPriorMeetings(
    db,
    meeting,
    sections.map((s) => s.title)
  );
  return { ...meeting, sections, prior };
}

/**
 * The most recent earlier meetings that look like this one. `meetings.type` is
 * not trusted (districts label it inconsistently), so similarity comes from the
 * title and section layout. A decision model judges a pool of recent meetings
 * (meeting-match-shared.ts) with the local matcher in similar-meetings.ts as
 * backup; only the winners are loaded in full.
 * Structure and recommended actions only: the review reads them to learn the
 * board's habits and what business carried over, so there is nothing here it
 * could cite or edit. Closed session is included on the same terms as the
 * meeting under review. Motions, votes and recorded outcomes (itemMinutes,
 * sectionMinutes, sections.motion) are deliberately never selected.
 */
async function loadPriorMeetings(
  db: TenantDatabase,
  meeting: { id: string; title: string; date: string },
  currentSectionTitles: string[]
): Promise<PriorMeetingContext[]> {
  const pool = await db.query.meetings.findMany({
    where: lt(meetingsTable.date, meeting.date),
    orderBy: [desc(meetingsTable.date)],
    limit: SIMILARITY_POOL,
    columns: { id: true, title: true, date: true },
    with: { sections: { columns: { title: true } } },
  });
  const current = { title: meeting.title, sectionTitles: currentSectionTitles };
  const candidates = pool.map((m) => ({
    id: m.id,
    title: m.title,
    date: m.date,
    sectionTitles: m.sections.map((s) => s.title),
  }));
  // First line: a decision model judges each candidate. Backup: the local
  // title/layout matcher, used whenever that call is unavailable, fails or
  // times out. A model that answers "none" is believed; only a missing answer
  // falls back.
  const scores = await scoreSimilarMeetings(current, candidates);
  const picked = scores
    ? pickByMatchScores(candidates, scores, PRIOR_MEETINGS_FOR_REVIEW)
    : pickSimilarMeetings(current, candidates, PRIOR_MEETINGS_FOR_REVIEW);
  // Ids, dates and scores only — enough to look the meetings up later, and no
  // district text in the logs. `jev` means the decision model answered;
  // `fallback` means the local matcher chose (the reason is logged by the call).
  console.log(
    `[meeting-feedback] prior meetings for ${meeting.id} via ${scores ? "jev" : "fallback"}: ` +
      `${candidates.length} candidate(s), ${picked.length} picked` +
      (picked.length > 0
        ? ` — ${picked
            .map(
              (m) =>
                `${m.id} (${m.date}, ${(
                  scores?.get(m.id) ?? meetingSimilarity(current, m)
                ).toFixed(2)})`
            )
            .join(", ")}`
        : "")
  );
  if (scores) {
    const considered = candidates
      .map((c) => `${c.id}:${(scores.get(c.id) ?? 0).toFixed(2)}`)
      .join(" ");
    console.log(`[meeting-feedback] jev scores for ${meeting.id}: ${considered}`);
  }
  if (picked.length === 0) return [];

  const rows = await db.query.meetings.findMany({
    where: inArray(
      meetingsTable.id,
      picked.map((m) => m.id)
    ),
    orderBy: [desc(meetingsTable.date)],
    columns: { title: true, date: true },
    with: {
      sections: {
        orderBy: [asc(sectionsTable.sortOrder)],
        columns: { title: true, isPrivate: true },
        with: {
          items: {
            orderBy: [asc(agendaItemsTable.sortOrder)],
            columns: { title: true, recommendedAction: true, isPrivate: true },
          },
        },
      },
    },
  });
  return rows.map((m) => ({
    title: m.title,
    date: m.date,
    sections: m.sections.map((s) => ({
      title: s.title,
      isPrivate: s.isPrivate,
      items: s.items.map((i) => ({
        title: i.title,
        recommendedAction: i.recommendedAction ?? "",
        isPrivate: i.isPrivate,
      })),
    })),
  }));
}

// ── Step: filter findings to only reference real ids ─────────

/**
 * A finding may only cite a section or item that exists in this meeting.
 * Applied per-finding rather than only to the finished set, because findings
 * now reach the browser as they generate — the live stream has to be held to
 * the same rule as what gets stored, or a hallucinated id would be rendered
 * for the seconds before the final filter dropped it.
 */
function isValidFinding(f: FeedbackFinding, ids: MeetingIds): boolean {
  if (f.scope.sectionId && !ids.sectionIds.has(f.scope.sectionId)) return false;
  if (f.scope.itemId && !ids.itemIds.has(f.scope.itemId)) return false;
  return true;
}

interface MeetingIds {
  sectionIds: Set<string>;
  itemIds: Set<string>;
}

function collectIds(meeting: MeetingForFeedback): MeetingIds {
  return {
    sectionIds: new Set(meeting.sections.map((s) => s.id)),
    itemIds: new Set(meeting.sections.flatMap((s) => s.items.map((i) => i.id))),
  };
}

function filterValidFindings(
  feedback: MeetingFeedback,
  ids: MeetingIds
): MeetingFeedback {
  return {
    summary: feedback.summary,
    findings: feedback.findings.filter((f) => isValidFinding(f, ids)),
  };
}

// ── Step: generate + save feedback ───────────────────────────

async function generateAndSave(
  db: TenantDatabase,
  meeting: MeetingForFeedback,
  onFinding?: (finding: FeedbackFinding) => void
): Promise<MeetingFeedbackResult | null> {
  const ids = collectIds(meeting);
  const result = await generateMeetingFeedback(
    meeting.title,
    meeting.date,
    meeting.type,
    meeting.sections,
    {
      priorMeetings: meeting.prior,
      ...(onFinding && {
        onFinding: (finding: FeedbackFinding) => {
          if (isValidFinding(finding, ids)) onFinding(finding);
        },
      }),
    }
  );
  if (!result) {
    console.error(`[meeting-feedback-workflow] No feedback returned for ${meeting.id}`);
    return null;
  }

  const cleaned = filterValidFindings(result.feedback, ids);
  const now = new Date();

  await db
    .insert(meetingFeedbackTable)
    .values({
      meetingId: meeting.id,
      content: cleaned,
      model: result.model,
      generatedAt: now,
    })
    .onConflictDoUpdate({
      target: meetingFeedbackTable.meetingId,
      set: {
        content: cleaned,
        model: result.model,
        generatedAt: now,
        updatedAt: now,
      },
    });

  return { feedback: cleaned, model: result.model, generatedAt: now };
}

// ── Orchestrator ─────────────────────────────────────────────

export interface MeetingFeedbackOptions {
  /**
   * Called for each finding as it is generated, already checked against this
   * meeting's real section/item ids. Lets a caller forward findings to the
   * browser during the run; the return value is still the complete review.
   */
  onFinding?: (finding: FeedbackFinding) => void;
}

export async function meetingFeedbackWorkflow(
  payload: MeetingFeedbackPayload,
  options?: MeetingFeedbackOptions
): Promise<MeetingFeedbackResult | null> {
  const db = await getTenantDb(payload.tenantId);
  const meeting = await loadMeetingForFeedback(db, payload.meetingId);
  // Closed-session content is sent as-is (see loadMeetingForFeedback), so the
  // row says so — a log that reads "not private" for a review that carried a
  // personnel section is worse than no log.
  const sentClosedSession = meeting.sections.some(
    (s) => s.isPrivate || s.items.some((i) => i.isPrivate)
  ) || meeting.prior.some((m) => m.sections.some((s) => s.isPrivate || s.items.some((i) => i.isPrivate)));
  const disclosureRowId = await recordAiSend({
    meetingId: payload.meetingId,
    tenantId: payload.tenantId,
    actorUserId: payload.actor?.userId ?? null,
    actorLabel: payload.actor?.label ?? null,
    wasPrivate: sentClosedSession,
    detail: sentClosedSession
      ? "Meeting quality review generated from agenda content including closed session"
      : "Meeting quality review generated from agenda content",
  });
  // The usage context has to wrap the whole generation, not just its start:
  // both passes resolve their attribution inside generateAndSave. Dispatch
  // tracking wraps it for the same reason and gets the sharper answer here —
  // the two passes run on DIFFERENT models, so the row records both.
  return trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId: payload.tenantId, trigger: "workflow" }, () =>
        generateAndSave(db, meeting, options?.onFinding)
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, payload.tenantId)
  );
}

// ── Re-check one item ────────────────────────────────────────

export interface ItemRecheckPayload {
  meetingId: string;
  itemId: string;
  tenantId: string;
  actor?: { userId: string; label: string } | null;
}

/**
 * Re-reviews one item and swaps its findings into the stored review, leaving
 * every other finding and the review's own timestamp alone (see
 * mergeItemRecheck). The model sees only that item under its own section
 * header, plus the same precedent meetings a full run gets, so judgements that
 * need the rest of the agenda (duplication, follow-ups) are not re-made here.
 *
 * Returns false when the item is not in the meeting or there is no review yet
 * to merge into; throws on generation failure like the full run.
 */
export async function itemFeedbackRecheckWorkflow(
  payload: ItemRecheckPayload
): Promise<boolean> {
  const db = await getTenantDb(payload.tenantId);
  const existing = await db.query.meetingFeedback.findFirst({
    where: eq(meetingFeedbackTable.meetingId, payload.meetingId),
  });
  if (!existing) return false;

  const meeting = await loadMeetingForFeedback(db, payload.meetingId);
  const section = meeting.sections.find((s) => s.items.some((i) => i.id === payload.itemId));
  const item = section?.items.find((i) => i.id === payload.itemId);
  if (!section || !item) return false;

  const sentClosedSession = section.isPrivate || item.isPrivate;
  const disclosureRowId = await recordAiSend({
    meetingId: payload.meetingId,
    tenantId: payload.tenantId,
    actorUserId: payload.actor?.userId ?? null,
    actorLabel: payload.actor?.label ?? null,
    wasPrivate: sentClosedSession,
    detail: sentClosedSession
      ? "Meeting quality review re-check of one item, including closed session"
      : "Meeting quality review re-check of one item",
  });

  const result = await trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId: payload.tenantId, trigger: "workflow" }, () =>
        generateMeetingFeedback(
          meeting.title,
          meeting.date,
          meeting.type,
          [{ ...section, items: [item] }],
          { priorMeetings: meeting.prior }
        )
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, payload.tenantId)
  );
  if (!result) throw new Error("Could not re-check this item. Please try again.");

  const merged = mergeItemRecheck(
    existing.content as MeetingFeedback,
    payload.itemId,
    itemFindingsFromRecheck(result.feedback.findings, payload.itemId, Date.now().toString(36)),
    Array.isArray(existing.acks) ? (existing.acks as { key: string; resolution?: "fixed" | "ignored" }[]) : []
  );
  await db
    .update(meetingFeedbackTable)
    .set({ content: merged.content, acks: merged.acks, updatedAt: new Date() })
    .where(eq(meetingFeedbackTable.id, existing.id));
  return true;
}
