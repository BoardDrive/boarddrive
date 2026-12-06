/**
 * AI Minutes Review — check a secretary's draft minutes against the AI Minute
 * Maker record of the same meeting.
 *
 * The agenda's quality review reads one corpus and asks whether it is ready to
 * publish. This reads two and asks a narrower question, so the loading step
 * does more work than that workflow's: it has to reconstruct the draft as the
 * secretary sees it (notes, motion wording, mover, seconder, per-member votes,
 * the recorded time as the .docx would print it) AND pull the stored
 * AUTO_MINUTES output to compare it against.
 *
 * With no AI run there is nothing to compare against, and asking the model to
 * check a draft against itself would produce confident nonsense. So the facts
 * pass is skipped and only the writing pass (spelling and grammar, which never
 * reads the record) runs; the stored review is marked `writingOnly` so the
 * drawer can say facts were not checked.
 *
 * **Once the minutes have been exported to Google, the Doc is what gets read**
 * — see `src/lib/minutes/exported-doc.ts`. The `itemMinutes` / `sectionMinutes`
 * rows below are frozen at hand-over from that point on, so reviewing them
 * would report spellings already fixed in Google and miss facts changed there.
 * The structured load still runs, for the meeting's title, date and the roster
 * of names the writing pass must not "correct"; it is the CORPUS that swaps.
 */
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import {
  meetings as meetingsTable,
  sections as sectionsTable,
  agendaItems as agendaItemsTable,
  itemMinutes as itemMinutesTable,
  sectionMinutes as sectionMinutesTable,
  minutesFeedback as minutesFeedbackTable,
  jobs as jobsTable,
  users as usersTable,
} from "@/lib/db/schema";
import { eq, and, asc, desc } from "drizzle-orm";
import { generateMinutesReview } from "@/ee/ai";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import type {
  DraftMinutesSection,
  DraftMotion,
  MinutesFinding,
  MinutesOutput,
  MinutesReview,
} from "@/ee/ai";
import {
  recordAiSend,
  stampAiSend,
  type AiActor,
} from "@/lib/ai-privacy";
import { stripHtml } from "@/lib/minutes-motion";
import { formatRecordedAt } from "@/lib/minutes-recorded-time";
import { getMinutesSeedFromAgenda, getTenantSetting } from "@/lib/settings";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";
import { readExportedMinutes, type ExportedMinutes } from "@/lib/minutes/exported-doc";
import { minutesOutputFromJobResult } from "@/ee/minutes/tiers";

export interface MinutesReviewPayload {
  meetingId: string;
  /** Tenant whose database holds the meeting. Required — a long AI call must
   *  not rely on request headers that may not survive it. */
  tenantId: string;
  /** Who asked for the review, for the disclosure row. */
  actor?: AiActor | null;
}

export interface MinutesReviewResult {
  review: MinutesReview;
  model: string | null;
  generatedAt: Date;
  /** The AUTO_MINUTES job this reading was made against; null for a
   *  writing-only review, which was made against none. */
  sourceJobId: string | null;
}

export interface MinutesReviewOptions {
  /** Called per finding as it generates, already checked against real ids. */
  onFinding?: (finding: MinutesFinding) => void;
}

// ── Step: the AI record ──────────────────────────────────────────────

interface AiRecord {
  jobId: string;
  output: MinutesOutput;
  completedAt: string | null;
}

/**
 * The newest COMPLETED AUTO_MINUTES run, in the same shape `/api/.../ai-notes`
 * serves the drawer — so the review is a reading of exactly the record the
 * secretary has open beside their draft, not some other run.
 */
async function loadAiRecord(db: TenantDatabase, meetingId: string): Promise<AiRecord | null> {
  const job = await db.query.jobs.findFirst({
    where: and(
      eq(jobsTable.meetingId, meetingId),
      eq(jobsTable.type, "AUTO_MINUTES"),
      eq(jobsTable.status, "COMPLETED")
    ),
    orderBy: [desc(jobsTable.completedAt)],
    columns: { id: true, result: true, completedAt: true },
  });
  if (!job?.result) return null;

  // Same reading as the AI Minutes drawer — classic and segmented runs alike.
  // A legacy plain-string run is the same situation as no run at all: there
  // is no structured record to compare against.
  const record = minutesOutputFromJobResult(job.result);
  if (!record) return null;
  const output = record.minutesOutput;

  return {
    jobId: job.id,
    output,
    completedAt: job.completedAt?.toISOString() ?? null,
  };
}

// ── Step: the draft ──────────────────────────────────────────────────

interface DraftMeeting {
  id: string;
  title: string;
  date: string;
  type: string;
  timeZone: string;
  sections: DraftMinutesSection[];
  /** Every name in this tenant's `users`, as the writing pass's allow-list. */
  memberNames: string[];
}

type MinutesRow = {
  notes: string | null;
  motionText: string | null;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: unknown;
  motionResult: string | null;
  votedAt: Date | null;
};

const VOTE_LABELS = new Set(["yes", "no", "abstain", "present", "absent"]);

/**
 * One entry's motion as the record will read it.
 *
 * Tallies are computed here rather than asked of the model, because the model
 * is being asked to CHECK a tally — handing it the raw ballot and letting it
 * do the arithmetic would put the thing under test on both sides of the
 * comparison.
 */
function draftMotionFor(
  row: MinutesRow | undefined,
  fallbackMotionText: string,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string
): DraftMotion | null {
  if (!row) return null;

  const votes = (row.votes ?? {}) as Record<string, unknown>;
  const individualVotes: { memberName: string; vote: string }[] = [];
  let votesFor = 0;
  let votesAgainst = 0;
  let abstentions = 0;
  for (const [userId, raw] of Object.entries(votes)) {
    const vote = typeof raw === "string" ? raw.toLowerCase() : "";
    if (!VOTE_LABELS.has(vote)) continue;
    individualVotes.push({ memberName: memberNames[userId] ?? "Unknown member", vote });
    if (vote === "yes") votesFor++;
    else if (vote === "no") votesAgainst++;
    else if (vote === "abstain") abstentions++;
  }

  const text = row.motionText?.trim() || fallbackMotionText.trim();
  const result =
    row.motionResult === "CARRIED" || row.motionResult === "FAILED" ? row.motionResult : null;

  // Nothing recorded at all is "no motion", not an empty one — an empty motion
  // block invites the model to report every ceremonial item as an omission.
  if (!text && !row.motionByUserId && !row.secondedByUserId && !result && individualVotes.length === 0) {
    return null;
  }

  // formatRecordedAt is what the .docx prints, including its rule that a time
  // landing off the meeting's own day is marked rather than shown as a plain
  // clock time. The model should read exactly what the record reads.
  const recorded = formatRecordedAt(row.votedAt, meetingDate, timeZone);

  return {
    text,
    movedBy: row.motionByUserId ? memberNames[row.motionByUserId] ?? "Unknown member" : null,
    secondedBy: row.secondedByUserId
      ? memberNames[row.secondedByUserId] ?? "Unknown member"
      : null,
    result,
    votesFor,
    votesAgainst,
    abstentions,
    individualVotes,
    recordedAt: recorded ? recorded.text : null,
  };
}

async function loadDraft(
  db: TenantDatabase,
  meetingId: string,
  tenantId: string
): Promise<DraftMeeting> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { id: true, title: true, date: true, type: true, motionsInNotes: true },
  });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found`);
  // A committee meeting keeps its motions in the notes, so there is no motion
  // field to review — and whatever was recorded before the switch is not in
  // the minutes either (see buildMinutesDocxArgs).
  const { motionsInNotes, ...meetingFields } = meeting;

  // Closed session is included: this is the secretary's own working document
  // (superusers only), she may keep a board version with it and strip it by hand
  // for the public one, and the send is recorded as such in the disclosure log.
  const sectionRows = await db.query.sections.findMany({
    where: eq(sectionsTable.meetingId, meetingId),
    orderBy: [asc(sectionsTable.sortOrder)],
  });

  const [itemMinutesRows, sectionMinutesRows, timeZoneSetting] = await Promise.all([
    db.query.itemMinutes.findMany({ where: eq(itemMinutesTable.meetingId, meetingId) }),
    db.query.sectionMinutes.findMany({ where: eq(sectionMinutesTable.meetingId, meetingId) }),
    getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId).catch(() => null),
  ]);
  // Whether an untouched entry starts from its planning description — the same
  // switch the editors and the export use, so what is reviewed is what the
  // sheet shows.
  const seedFromAgenda = await getMinutesSeedFromAgenda(tenantId).catch(() => false);
  const timeZone = resolveTimeZone(timeZoneSetting);

  const byItemId = new Map(itemMinutesRows.map((r) => [r.agendaItemId, r]));
  const bySectionId = new Map(sectionMinutesRows.map((r) => [r.sectionId, r]));

  // Every user, not only current BOARD_MEMBERs — a vote cast by someone whose
  // role has since changed still has to render with a real name, or the review
  // reports an attribution error the district cannot act on.
  const memberNames: Record<string, string> = {};
  for (const row of await db
    .select({ id: usersTable.id, name: usersTable.name })
    .from(usersTable)) {
    if (row.name) memberNames[row.id] = row.name;
  }

  const sections: DraftMinutesSection[] = [];
  for (const section of sectionRows) {
    const itemRows = await db.query.agendaItems.findMany({
      where: eq(agendaItemsTable.sectionId, section.id),
      orderBy: [asc(agendaItemsTable.sortOrder)],
    });
    const sm = bySectionId.get(section.id);
    sections.push({
      id: section.id,
      title: section.title,
      // The sheet seeds an untouched entry from its planning description when
      // the district has that on, so that is what the secretary sees and
      // therefore what gets checked.
      notes: stripHtml(sm?.notes || (seedFromAgenda ? section.description : "") || ""),
      motion: motionsInNotes ? null : draftMotionFor(
        sm,
        seedFromAgenda ? stripHtml(section.motion ?? "") : "",
        memberNames,
        meeting.date,
        timeZone
      ),
      // A skipped item is not in the minutes, so there is nothing to review.
      items: itemRows.filter((item) => !byItemId.get(item.id)?.skipped).map((item) => {
        const im = byItemId.get(item.id);
        return {
          id: item.id,
          title: item.title,
          notes: stripHtml(im?.notes || (seedFromAgenda ? item.description : "") || ""),
          motion: motionsInNotes ? null : draftMotionFor(
            im,
            seedFromAgenda ? item.recommendedAction ?? "" : "",
            memberNames,
            meeting.date,
            timeZone
          ),
        };
      }),
    });
  }

  return {
    ...meetingFields,
    timeZone,
    sections,
    // The whole roster, not only the people who happen to appear in a motion:
    // a name in the prose ("Dr. Ruiz reviewed the bids") is exactly the one a
    // spell-checker would rewrite, and it never touches a votes column.
    memberNames: Object.values(memberNames),
  };
}

// ── Step: keep findings pointed at real entries ──────────────────────

interface DraftIds {
  sectionIds: Set<string>;
  itemIds: Set<string>;
}

function collectIds(draft: DraftMeeting): DraftIds {
  return {
    sectionIds: new Set(draft.sections.map((s) => s.id)),
    itemIds: new Set(draft.sections.flatMap((s) => s.items.map((i) => i.id))),
  };
}

/**
 * A finding may only cite an entry that exists in this draft. Applied
 * per-finding as well as to the finished set, because findings reach the
 * drawer as they generate — a hallucinated id would otherwise be rendered for
 * the seconds before the final filter dropped it.
 */
function isValidFinding(f: MinutesFinding, ids: DraftIds): boolean {
  if (f.scope.sectionId && !ids.sectionIds.has(f.scope.sectionId)) return false;
  if (f.scope.itemId && !ids.itemIds.has(f.scope.itemId)) return false;
  return true;
}

// ── Step: generate + save ────────────────────────────────────────────

async function generateAndSave(
  db: TenantDatabase,
  draft: DraftMeeting,
  ai: AiRecord | null,
  exported: ExportedMinutes | null,
  onFinding?: (finding: MinutesFinding) => void
): Promise<MinutesReviewResult | null> {
  const ids = collectIds(draft);
  const result = await generateMinutesReview(
    {
      meetingTitle: draft.title,
      date: draft.date,
      type: draft.type,
      timeZone: draft.timeZone,
      sections: draft.sections,
      aiMinutes: ai?.output ?? null,
      aiGeneratedAt: ai?.completedAt ?? null,
      memberNames: draft.memberNames,
      // Set only after an export. `buildMinutesReviewContext` treats it as a
      // replacement for `sections`, not an addition — two versions of the same
      // minutes in one prompt would have the model reporting the differences
      // between them as findings.
      exportedDoc: exported ? { text: exported.text, source: exported.source } : null,
    },
    onFinding
      ? {
          onFinding: (finding) => {
            if (isValidFinding(finding, ids)) onFinding(finding);
          },
        }
      : undefined
  );
  if (!result) {
    console.error(`[minutes-review-workflow] No review returned for ${draft.id}`);
    return null;
  }

  const cleaned: MinutesReview = {
    summary: result.review.summary,
    findings: result.review.findings.filter((f) => isValidFinding(f, ids)),
    ...(result.review.writingOnly ? { writingOnly: true } : {}),
  };
  const now = new Date();

  await db
    .insert(minutesFeedbackTable)
    .values({
      meetingId: draft.id,
      content: cleaned,
      model: result.model,
      sourceJobId: ai?.jobId ?? null,
      generatedAt: now,
    })
    .onConflictDoUpdate({
      target: minutesFeedbackTable.meetingId,
      set: {
        content: cleaned,
        model: result.model,
        sourceJobId: ai?.jobId ?? null,
        generatedAt: now,
        updatedAt: now,
      },
    });

  return { review: cleaned, model: result.model, generatedAt: now, sourceJobId: ai?.jobId ?? null };
}

// ── Orchestrator ─────────────────────────────────────────────────────

export async function minutesReviewWorkflow(
  payload: MinutesReviewPayload,
  options?: MinutesReviewOptions
): Promise<MinutesReviewResult | null> {
  const db = await getTenantDb(payload.tenantId);
  // Null is a supported state, not an error: the writing pass still runs.
  const ai = await loadAiRecord(db, payload.meetingId);
  const [draft, exported] = await Promise.all([
    loadDraft(db, payload.meetingId, payload.tenantId),
    // Throws rather than falling back to the frozen rows when the Doc exists
    // and cannot be read — see the module doc.
    readExportedMinutes(db, payload.meetingId, payload.tenantId),
  ]);

  const disclosureRowId = await recordAiSend({
    meetingId: payload.meetingId,
    tenantId: payload.tenantId,
    actorUserId: payload.actor?.userId ?? null,
    actorLabel: payload.actor?.label ?? null,
    wasPrivate: true,
    detail: ai
      ? exported?.source === "finalized"
        ? "Finalized minutes document checked against the AI Minutes record (closed session included)"
        : exported
          ? `Exported minutes Google Doc checked against the AI Minutes record (closed session included)`
          : "Draft minutes checked against the AI Minutes record (closed session included)"
      : exported?.source === "finalized"
        ? "Finalized minutes document checked for spelling and grammar only, motions and votes withheld (closed session included)"
        : exported
          ? "Exported minutes Google Doc checked for spelling and grammar only, motions and votes withheld (closed session included)"
          : "Draft minutes checked for spelling and grammar only, motions and votes withheld (closed session included)",
  });

  return trackAiDispatch(
    () =>
      runWithAiUsageContext({ tenantId: payload.tenantId, trigger: "workflow" }, () =>
        generateAndSave(db, draft, ai, exported, options?.onFinding)
      ),
    (dispatch) => stampAiSend(disclosureRowId, dispatch, payload.tenantId)
  );
}
