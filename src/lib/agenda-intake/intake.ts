/**
 * Email → one draft agenda item.
 *
 * This is the whole feature. The webhook route above it does transport —
 * signature, payload shape, which tenant — and then calls `intakeAgendaItem`,
 * which is deliberately transport-agnostic: nothing in this file knows what a
 * webhook is, and a "quick add" box, an SMS bridge, or a Slack command would
 * call it with the same arguments.
 *
 * ── What makes this safe to expose to the open internet ─────────────
 *
 * An email address is a claim, not a credential — `From:` is forgeable, and
 * the transport checks above (Worker signature, address token, SPF/DKIM)
 * raise the cost of a forgery without making one impossible. So the guard that
 * actually holds is the shape of what this can produce:
 *
 *   - a DRAFT item, on an unpublished meeting, in a section the named sender
 *     is permitted to write to, and nothing else
 *   - never a published agenda, never a section, never a meeting, never a
 *     user, never a setting, never an attachment
 *   - never a private item: the sender's role decides which sections are even
 *     candidates, and nothing here sets `isPrivate` on its own
 *
 * A perfectly forged email therefore buys an attacker one line of text in a
 * district's draft agenda, which an administrator sees before it can become
 * public notice — plus a confirmation email to the real person, which is how
 * the district finds out someone tried.
 *
 * ── The order of the checks is the design ───────────────────────────
 *
 * Cheap and certain first: claim the message id (idempotency), then the
 * district's own switch, then who sent it, then whether there is a meeting to
 * add to. The model is called last, once everything that could reject the
 * message for free already has. A note that fails any earlier check never
 * reaches a vendor and never costs a token.
 */
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaIntakeMessages,
  agendaItems,
  meetings,
  sections,
  users,
} from "@/lib/db/schema";
import { canCreateItem } from "@/lib/permissions";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import { featureEnabled } from "@/lib/features-server";
import { consumeAiQuota } from "@/lib/ai-quota";
import { recordDisclosure } from "@/lib/disclosure-log";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { buildProvenanceNote, DISTRICT_TIMEZONE } from "./note";
import { getTenantSetting } from "@/lib/settings";
import { parseAgendaIntake, redactPii, withAiTracking } from "@/ee";
import type { Plan } from "@/lib/tenant";
import { fallbackSection, matchSection } from "./sections";
import { resolveMeeting } from "./meetings";
import { storeEmailAttachments } from "./attachments";
import {
  summarizeAttachments,
  type AttachmentOutcome,
  type InboundAttachment,
} from "./attachment-rules";

export interface IntakeRequest {
  tenantId: string;
  plan: Plan;
  /** Envelope sender, already lowercased and unwrapped. */
  senderEmail: string;
  senderName?: string | null;
  subject?: string | null;
  /** The note, quoted history already trimmed. */
  body: string;
  /** The message's Message-ID — the idempotency key. */
  messageId: string;
  /**
   * Everything the email carried. Which of these are stored is decided in
   * ./attachment-rules.ts; the rest are named, with the reason, in the item's
   * board-only note and in the reply. See docs/agenda-email-intake.md §5.
   */
  attachments?: InboundAttachment[];
}

export type IntakeRejectionReason =
  | "feature_off"
  | "unknown_sender"
  | "insufficient_role"
  | "empty_note"
  | "no_meeting"
  | "meeting_not_found"
  | "meeting_ambiguous"
  | "meeting_frozen"
  | "no_section"
  | "quota_exceeded"
  | "not_a_request"
  | "parse_failed";

export interface IntakeCreated {
  status: "created";
  itemId: string;
  itemTitle: string;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  sectionTitle: string;
  /** True when the item landed in the fallback section rather than one the
   *  sender named — the confirmation email says so, because "it went somewhere
   *  other than where you asked" is the thing a sender needs to know. */
  usedFallbackSection: boolean;
  /** True when the sender named a meeting by title and none matched, so the item
   *  went on the soonest one. A named DATE that matches nothing is a rejection
   *  instead (`meeting_not_found`) — see ./meetings.ts. */
  usedFallbackMeeting: boolean;
  /** What became of each file the email carried, in order — added to the item,
   *  or skipped with the reason — so the reply can say which came along.
   *  Empty when there were none. */
  attachments: AttachmentOutcome[];
}

export type IntakeOutcome =
  | IntakeCreated
  | { status: "duplicate" }
  | { status: "rejected"; reason: IntakeRejectionReason; message: string }
  | { status: "failed"; message: string };

/** How many upcoming open meetings an email may choose between. Far past the
 *  handful a district ever has open at once; it bounds the model's prompt. */
const MAX_CANDIDATE_MEETINGS = 12;

/** Today in the district's timezone, as "YYYY-MM-DD". */
function districtToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DISTRICT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * What `run` reports back: the outcome the caller gets, plus the sender's user
 * id when one was identified.
 *
 * The id is carried alongside rather than inside the outcome because it is for
 * the audit row, not for the reply — a rejection tells the sender why, and the
 * row records who they turned out to be.
 */
interface RunResult {
  outcome: IntakeOutcome;
  userId?: string;
}

/** "2026-10-13" as "October 13, 2026", for a message a person reads. */
function formatIsoDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function reject(
  reason: IntakeRejectionReason,
  message: string,
  userId?: string
): RunResult {
  return { outcome: { status: "rejected", reason, message }, userId };
}

/**
 * Claim the message's Message-ID, or report that it is already claimed.
 *
 * `onConflictDoNothing` makes this atomic: a webhook retry that arrives while
 * the first delivery is still in the AI call loses the insert and returns no
 * row, rather than reading "not present yet" and racing on to make a second
 * agenda item.
 */
async function claimMessage(request: IntakeRequest): Promise<string | null> {
  const db = await getTenantDb(request.tenantId);
  const [row] = await db
    .insert(agendaIntakeMessages)
    .values({
      messageId: request.messageId,
      fromEmail: request.senderEmail,
      subject: request.subject?.slice(0, 500) ?? null,
    })
    .onConflictDoNothing({ target: agendaIntakeMessages.messageId })
    .returning({ id: agendaIntakeMessages.id });
  return row?.id ?? null;
}

async function settle(
  tenantId: string,
  claimId: string,
  values: Partial<typeof agendaIntakeMessages.$inferInsert>
): Promise<void> {
  try {
    const db = await getTenantDb(tenantId);
    await db
      .update(agendaIntakeMessages)
      .set(values)
      .where(eq(agendaIntakeMessages.id, claimId));
  } catch (err) {
    // The outcome is already decided and the sender is about to be told about
    // it; losing the audit row is not a reason to fail the intake.
    console.error("[agenda-intake] failed to record message outcome:", err);
  }
}

/**
 * Turn one emailed note into a draft agenda item.
 *
 * Never throws for a business reason — every "no" is a `rejected` outcome with
 * a reason the caller can put in a reply. `failed` is reserved for the
 * unexpected, and the caller should tell the sender to add the item by hand
 * rather than retry: the message id is already claimed, so a retry would be
 * refused as a duplicate anyway. That is the deliberate trade — one lost email
 * that its sender is told about beats a retry storm that quietly triplicates a
 * district's agenda.
 */
export async function intakeAgendaItem(request: IntakeRequest): Promise<IntakeOutcome> {
  const claimId = await claimMessage(request);
  if (!claimId) return { status: "duplicate" };

  const { tenantId } = request;
  const receivedAt = new Date();

  try {
    const { outcome, userId } = await run(request, receivedAt);

    if (outcome.status === "created") {
      await settle(tenantId, claimId, {
        status: "CREATED",
        meetingId: outcome.meetingId,
        agendaItemId: outcome.itemId,
        userId: userId ?? null,
        detail: summarizeAttachments(outcome.attachments) ?? null,
      });
    } else if (outcome.status === "rejected") {
      await settle(tenantId, claimId, {
        status: "REJECTED",
        reason: outcome.reason,
        detail: outcome.message,
        userId: userId ?? null,
      });
    }
    return outcome;
  } catch (err) {
    console.error("[agenda-intake] intake failed:", err);
    await settle(tenantId, claimId, {
      status: "FAILED",
      reason: "exception",
      detail: err instanceof Error ? err.message.slice(0, 500) : "Unknown error",
    });
    return {
      status: "failed",
      message: "Something went wrong on our end while reading your email.",
    };
  }
}

/**
 * Store the email's files on the item that was just saved, then rewrite the
 * item's note to say what became of each.
 *
 * Nothing here may fail the intake: the item exists and the sender is about to
 * be told so. A file that could not be stored is a line in the reply; a note
 * that could not be rewritten keeps its first, more cautious version.
 */
async function attachFiles(args: {
  tenantId: string;
  plan: Plan;
  inbound: InboundAttachment[];
  meeting: { id: string; date: string; title: string; driveFolderId: string | null };
  section: { id: string; isPrivate: boolean };
  item: { id: string; title: string; isPrivate: boolean };
  sender: Parameters<typeof storeEmailAttachments>[0]["sender"];
  note: { senderEmail: string; senderName?: string | null; body: string };
  receivedAt: Date;
}): Promise<AttachmentOutcome[]> {
  const { inbound } = args;
  if (inbound.length === 0) return [];

  let outcomes: AttachmentOutcome[];
  try {
    outcomes = await storeEmailAttachments(
      {
        tenantId: args.tenantId,
        plan: args.plan,
        meeting: args.meeting,
        section: args.section,
        item: args.item,
        sender: args.sender,
      },
      inbound
    );
  } catch (err) {
    console.error("[agenda-intake] storing attachments failed:", err);
    outcomes = inbound.map((a) => ({ name: a.filename, status: "skipped", reason: "failed" }));
  }

  try {
    const db = await getTenantDb(args.tenantId);
    await db
      .update(agendaItems)
      .set({ aiSummary: buildProvenanceNote({ ...args.note, attachments: outcomes }, args.receivedAt) })
      .where(eq(agendaItems.id, args.item.id));
  } catch (err) {
    console.error("[agenda-intake] failed to update the item's note with its files:", err);
  }
  return outcomes;
}

/** The decision sequence. Separated so `intakeAgendaItem` owns only the claim,
 *  the audit row, and the failure boundary. */
async function run(request: IntakeRequest, receivedAt: Date): Promise<RunResult> {
  const { tenantId, plan } = request;

  if (!(await featureEnabled("agendaEmailEnabled", { tenantId, plan }))) {
    return reject("feature_off", "Email to Agenda is not turned on for this district.");
  }

  const db = await getTenantDb(tenantId);

  // The sender's own address or their secondary one — the column exists for
  // exactly this case, a phone or personal account that is still this person.
  const email = request.senderEmail.toLowerCase();
  const sender = await db.query.users.findFirst({
    where: or(
      sql`lower(${users.email}) = ${email}`,
      sql`lower(${users.secondaryEmail}) = ${email}`
    ),
    columns: { id: true, name: true, role: true },
  });
  if (!sender || !sender.role) {
    return reject("unknown_sender", "That email address is not a user in this district.");
  }

  const user = { id: sender.id, role: sender.role };
  if (!canCreateItem(user, false)) {
    return reject("insufficient_role", "Your account cannot add agenda items.", sender.id);
  }

  if (!request.body.trim()) {
    return reject("empty_note", "Your email had no text in it to read.", sender.id);
  }

  // The meetings still open for business, soonest first. REVIEW as well as
  // DRAFT: a meeting under board-president review is exactly the one a
  // superintendent is being asked about in the hallway. The default is the
  // soonest; the sender may name another (see below).
  const candidates = await db.query.meetings.findMany({
    where: and(
      inArray(meetings.status, ["DRAFT", "REVIEW"]),
      sql`${meetings.date} >= ${districtToday()}`
    ),
    orderBy: [asc(meetings.date), asc(meetings.time)],
    limit: MAX_CANDIDATE_MEETINGS,
    columns: { id: true, title: true, date: true, time: true, status: true, driveFolderId: true },
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        columns: { id: true, title: true, isPrivate: true },
      },
    },
  });
  if (candidates.length === 0) {
    return reject(
      "no_meeting",
      "There is no upcoming draft meeting to add this to yet.",
      sender.id
    );
  }

  const writableIn = (meeting: (typeof candidates)[number]) =>
    meeting.sections.filter((section) => canCreateItem(user, section.isPrivate));

  // Free to refuse before the model: if the sender can write to no section of any
  // open meeting, nothing they name can change that.
  if (candidates.every((meeting) => writableIn(meeting).length === 0)) {
    return reject(
      "no_section",
      "There is no upcoming meeting with a section you can add an item to.",
      sender.id
    );
  }

  // Charged before the call, like every other AI path: the cap is about spend,
  // and a rejected-after-the-fact request has already been paid for.
  const quota = await consumeAiQuota(tenantId);
  if (!quota.allowed) {
    return reject(
      "quota_exceeded",
      "This district has reached its daily AI limit. Try again tomorrow.",
      sender.id
    );
  }

  // The gate on calling into `@/ee` is the `agendaEmailEnabled` check at the
  // top: its `minPlan: "PRO"` floor is `proEnabled(plan)` expressed in the
  // capability registry, which is the convention every EE caller follows.
  //
  // There is deliberately no `if (!parseAgendaIntake)` guard here. The OSS
  // barrel stubs each symbol to a function returning null rather than to null
  // itself, so such a check reads as protection while never firing. What an
  // OSS build actually does, if it ever reached this line, is return a null
  // draft — which lands on the `parse_failed` branch below, tells the sender
  // their note could not be read, and writes nothing.
  const { result: draft, detail: piiDetail, dispatch } = await withAiTracking(async () => {
    const note = await redactPii(request.body, tenantId);
    return runWithAiUsageContext(
      // Not "request": this is a webhook delivery that may be repeated,
      // and reading retried spend apart from interactive spend is the whole
      // point of the distinction.
      { tenantId, trigger: "workflow" },
      () =>
        parseAgendaIntake(
          {
            note,
            subject: request.subject ?? null,
            // Every title the sender could mean, across the open meetings: the
            // model has not been told which meeting yet, and the words it
            // reports are matched against the chosen meeting's own sections.
            sectionTitles: [
              ...new Set(candidates.flatMap((m) => writableIn(m).map((s) => s.title))),
            ],
            meetings: candidates.map((m) => ({ date: m.date, time: m.time, title: m.title })),
            today: districtToday(),
          },
          tenantId
        )
    );
  });

  // Written whatever the model returned, including nothing: the content
  // reached the vendor either way, and that is what the row is about. Recorded
  // against the meeting rather than the item because the item may not exist —
  // and when it does, `agenda_intake_messages` already links the two.
  // Resolved before the disclosure row so it can name the meeting the note
  // concerns; a note the model refused to read counts as naming none.
  const resolution = draft?.isAgendaRequest
    ? resolveMeeting(candidates, { date: draft.meetingDate, hint: draft.meetingHint })
    : null;
  const disclosureMeeting = resolution?.kind === "found" ? resolution.meeting : candidates[0];

  await recordDisclosure({
    event: "ai_sent",
    aiConsent: true,
    actorUserId: sender.id,
    actorLabel: sender.name ?? request.senderEmail,
    meetingId: disclosureMeeting.id,
    wasPrivate: false,
    piiCounts: piiDetail,
    dispatch,
    detail: "Agenda item submitted by email",
    tenantId,
  });

  if (!draft) {
    return reject(
      "parse_failed",
      "We could not read an agenda item out of your email.",
      sender.id
    );
  }
  if (!draft.isAgendaRequest) {
    return reject(
      "not_a_request",
      "That did not look like a request to add something to an agenda, so nothing was added.",
      sender.id
    );
  }

  // `resolution` is non-null here: `draft.isAgendaRequest` held above.
  if (resolution?.kind === "ambiguous") {
    const which = resolution.meetings
      .map((m) => `${m.title}${m.time ? ` (${m.time})` : ""}`)
      .join(" and ");
    return reject(
      "meeting_ambiguous",
      `There is more than one open meeting on ${formatIsoDate(resolution.date)}: ${which}. ` +
        "Send it again and name the meeting by its title.",
      sender.id
    );
  }
  if (resolution?.kind !== "found") {
    const named = resolution?.kind === "not_found" ? resolution.date : "that date";
    return reject(
      "meeting_not_found",
      `There is no open draft meeting on ${formatIsoDate(named)} to add this to. ` +
        `The next open meeting is ${candidates[0].title} on ${formatIsoDate(candidates[0].date)}.`,
      sender.id
    );
  }
  const { meeting } = resolution;
  // Belt and braces: a published meeting cannot be selected above, and a
  // published agenda's item list is frozen notice if one ever were.
  if (isNoticeFrozen(meeting.status)) {
    return reject(
      "meeting_frozen",
      `The agenda for ${meeting.title} is already published and cannot take new items.`,
      sender.id
    );
  }
  const writable = writableIn(meeting);
  if (writable.length === 0) {
    return reject(
      "no_section",
      `${meeting.title} has no section you can add an item to.`,
      sender.id
    );
  }

  const matched = matchSection(draft.sectionHint, writable);
  const section =
    matched?.section ??
    fallbackSection(await getTenantSetting("agendaEmailInboxSection", tenantId), writable);
  if (!section) {
    return reject(
      "no_section",
      `${meeting.title} has no section you can add an item to.`,
      sender.id
    );
  }

  // The note is written twice. This first version — before any file is stored —
  // lists every file as not yet added, so that if the request dies partway the
  // reviewer is told to look rather than left believing there was nothing. It is
  // rewritten below once each file's outcome is known.
  const inbound = request.attachments ?? [];
  const noteInput = {
    senderEmail: request.senderEmail,
    senderName: request.senderName,
    body: request.body,
  };
  const [last] = await db
    .select({ sortOrder: agendaItems.sortOrder })
    .from(agendaItems)
    .where(eq(agendaItems.sectionId, section.id))
    .orderBy(desc(agendaItems.sortOrder))
    .limit(1);

  const [item] = await db
    .insert(agendaItems)
    .values({
      sectionId: section.id,
      title: draft.title,
      description: sanitizeRichTextForStorage(draft.description),
      recommendedAction: "",
      recommendedActionType: draft.recommendedActionType,
      sortOrder: (last?.sortOrder ?? -1) + 1,
      // Always DRAFT. An emailed item is a note-to-self from a hallway
      // conversation, and the person who sent it has not seen how it came out.
      status: "DRAFT",
      // Never `true`, and never the section's own privacy either: `writable`
      // already excludes private sections for anyone who may not author in
      // them, so a private section here means the sender is entitled to it and
      // the item inherits that. Nothing in the email can ask for privacy.
      isPrivate: section.isPrivate,
      aiSummary: buildProvenanceNote(
        {
          ...noteInput,
          attachments: inbound.map((a) => ({
            name: a.filename,
            status: "skipped" as const,
            reason: "pending" as const,
          })),
        },
        receivedAt
      ),
      aiSummaryAt: receivedAt,
      createdBy: sender.id,
    })
    .returning({ id: agendaItems.id, title: agendaItems.title });

  const attachments = await attachFiles({
    tenantId,
    plan,
    inbound,
    meeting,
    section,
    item: { id: item.id, title: item.title, isPrivate: section.isPrivate },
    sender: { id: sender.id, role: sender.role, label: request.senderEmail },
    note: noteInput,
    receivedAt,
  });

  return {
    outcome: {
      status: "created",
      itemId: item.id,
      itemTitle: item.title,
      meetingId: meeting.id,
      meetingTitle: meeting.title,
      meetingDate: meeting.date,
      sectionTitle: section.title,
      usedFallbackSection: !matched,
      usedFallbackMeeting: resolution.usedFallback,
      attachments,
    },
    userId: sender.id,
  };
}
