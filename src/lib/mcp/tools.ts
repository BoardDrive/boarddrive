/**
 * The MCP connector's tools: what an external AI assistant (Grok) can read on
 * a person's behalf.
 *
 * **Public content only.** The assistant's vendor is outside the AI Gateway,
 * so the `zeroDataRetention` flag every model call in this app carries does NOT
 * reach it. The connector therefore sends only the parts of an agenda that are
 * public, never anything a signed-in role adds on top:
 *
 *   - Meetings the person could open in the app, by the app's own gate
 *     (`meetingHiddenFromViewer`): PUBLISHED for everyone; REVIEW for the
 *     agenda writers and whoever the district's `reviewPreviewAudience` admits;
 *     DRAFT for the agenda writers only (never a board role). ARCHIVED is never
 *     served. Every result says which status it is, so the assistant can tell
 *     a draft from a published agenda. A signed-in member sees a PUBLISHED
 *     meeting at once in the app, so the public-release embargo does not apply.
 *   - Private sections, private items and private attachments are removed
 *     (`aiVisibleSections` / `aiVisibleItems` / `aiVisibleAttachments`), and an
 *     id that names one answers "not found", the same as an id that does not
 *     exist.
 *   - The fields the public viewer shows: item title, description,
 *     recommended action, attachment file names. Not the Private note, not the
 *     board summary, not attachment descriptions or summaries — the public
 *     viewer withholds those (`hideAiForViewer`).
 *   - Text from a PUBLISHED meeting goes out verbatim: it is public notice,
 *     shown unredacted on the public agenda, so redacting the copy sent here
 *     protects nothing and only garbles it. Text from a DRAFT or REVIEW meeting
 *     is not public yet, so it is PII-redacted (`redactBoardTexts`), titles
 *     included; `redactPii` fails closed, and nothing here catches it. The
 *     decision is per meeting, at call time (`redactsForStatus`). Attachment
 *     file names were already scrubbed when they were uploaded.
 *   - Attachment bodies are never read.
 *
 * Deliberately NOT applied: the district's `hideFromPublic` ("agendas require
 * sign-in") switch. It decides whether strangers may browse the archive; the
 * token holder is a signed-in member.
 *
 * Read-only, with one exception: `call_me_about_meeting` places a phone
 * briefing (src/ee/voice). That is not a way around the rules above — the call
 * is a separate conversation on the phone-briefing service, through the AI
 * Gateway with zero data retention, and none of what is said on it comes back
 * here; the assistant learns only that a call was placed. It dials only the
 * number already on the person's account, never one the assistant supplies:
 * the briefing reads board-only material to whoever answers. It goes through
 * exactly the gates the "Call me" dialog does (`checkBriefingAccess`,
 * `placeBriefingCall`), and is listed only to people the district has given
 * phone briefings.
 *
 * Tool definitions live here rather than in the service so they ship with
 * the app that enforces them; services/mcp-server fetches the list.
 */
import { and, asc, desc, eq, gte, ilike, inArray, lt } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  meetings as meetingsTable,
  sections as sectionsTable,
  users as usersTable,
} from "@/lib/db/schema";
import { aiVisibleAttachments, aiVisibleItems, aiVisibleSections } from "@/lib/ai-privacy";
import { htmlToPlainText, redactBoardTexts } from "@/lib/board-context";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { recordDisclosure } from "@/lib/disclosure-log";
import { getTenantSetting } from "@/lib/settings";
import { meetingHiddenFromViewer } from "@/lib/db/queries";
import {
  REVIEW_PREVIEW_SETTING_KEY,
  parseReviewPreviewAudience,
  type ReviewPreviewAudience,
} from "@/lib/review-preview";
import type { MeetingStatus } from "@/lib/types";
import { featureEnabled } from "@/lib/features-server";
import { featureEnabledForUser } from "@/lib/feature-allowlist";
import { checkBriefingAccess, normalizePhoneNumber, placeBriefingCall } from "@/ee";
import type { McpCaller } from "./tokens";

interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "list_meetings",
    title: "List board meetings",
    description:
      "List the school board meetings you can see in BoardDrive, with each meeting's id, date, time, title, location and status (PUBLISHED, REVIEW or DRAFT — a DRAFT or REVIEW agenda is not final and not yet public). Use the id with get_agenda.",
    inputSchema: {
      type: "object",
      properties: {
        when: {
          type: "string",
          enum: ["upcoming", "past", "all"],
          description: "upcoming = today or later (soonest first); past = before today (most recent first); all = both. Default upcoming.",
        },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_agenda",
    title: "Get a meeting's agenda",
    description:
      "The public parts of one meeting's agenda: its sections in order and each section's items with their ids and titles. Private sections and items are never included. Use an item id with get_agenda_item for the item's details.",
    inputSchema: {
      type: "object",
      properties: { meeting_id: { type: "string", description: "A meeting id from list_meetings." } },
      required: ["meeting_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_agenda_item",
    title: "Get an agenda item",
    description:
      "One public agenda item: its description, recommended action and the names of its public attachments. Published items are exactly as on the public agenda; in a DRAFT or REVIEW agenda, personal information about people other than board members and staff is redacted.",
    inputSchema: {
      type: "object",
      properties: { item_id: { type: "string", description: "An item id from get_agenda or search_agenda_items." } },
      required: ["item_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_agenda_items",
    title: "Search agenda items",
    description:
      "Find non-private agenda items whose title contains the given words, across every meeting you can see, most recent first.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 100, description: "Words to look for in item titles." },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

const CALL_TOOL: McpToolDefinition = {
  name: "call_me_about_meeting",
  title: "Call me about a meeting",
  description:
    "Have BoardDrive's AI voice assistant phone you, at the number saved on your BoardDrive account, to talk through one meeting's agenda. The call can cover board-only material that this connector does not share, and nothing said on the call is returned here. Use it when the person asks to be called. Calls cannot go to any other number.",
  inputSchema: {
    type: "object",
    properties: { meeting_id: { type: "string", description: "A meeting id from list_meetings." } },
    required: ["meeting_id"],
    additionalProperties: false,
  },
};

/**
 * The tools this person is offered: the read tools always, the call tool only
 * when the district has phone briefings on for them. Every refusal is still
 * re-checked when the tool runs; this only keeps a tool off the list that
 * would always say no.
 */
export async function mcpToolsFor(caller: McpCaller): Promise<McpToolDefinition[]> {
  return (await phoneBriefingOffered(caller)) ? [...MCP_TOOLS, CALL_TOOL] : MCP_TOOLS;
}

async function phoneBriefingOffered(caller: McpCaller): Promise<boolean> {
  try {
    if (!(await featureEnabled("aiPhoneBriefingEnabled", { tenantId: caller.tenantId, plan: caller.plan }))) {
      return false;
    }
    const allowlist = await getTenantSetting("aiPhoneBriefingEmails", caller.tenantId);
    return featureEnabledForUser(true, allowlist, caller.user.email);
  } catch {
    return false;
  }
}

/** A refusal the assistant can read and act on ("not found", bad input). */
export class McpToolError extends Error {}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a tool returns: JSON text the assistant reads. */
type McpToolOutput = Record<string, unknown>;

export async function runMcpTool(
  caller: McpCaller,
  name: string,
  args: Record<string, unknown>,
  context: { origin: string }
): Promise<McpToolOutput> {
  // The name pass in redactPii reads this district's roster; a webhook has no
  // tenant headers to find it by.
  return runWithAiUsageContext({ tenantId: caller.tenantId, trigger: "request" }, async () => {
    switch (name) {
      case "list_meetings":
        return listMeetings(caller, args);
      case "get_agenda":
        return getAgenda(caller, args);
      case "get_agenda_item":
        return getAgendaItem(caller, args);
      case "search_agenda_items":
        return searchAgendaItems(caller, args);
      case CALL_TOOL.name:
        return callMeAboutMeeting(caller, args, context.origin);
      default:
        throw new McpToolError(`Unknown tool: ${name}`);
    }
  });
}

// ── Argument parsing ─────────────────────────────────────────────────────────

export function parseLimit(value: unknown, fallback = 10, max = 25): number {
  if (value === undefined || value === null) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) throw new McpToolError("limit must be a positive integer");
  return Math.min(n, max);
}

export function parseId(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
    throw new McpToolError(`${field} must be an id returned by another BoardDrive tool`);
  }
  return value.trim().toLowerCase();
}

/** `%` and `_` are LIKE wildcards; a query is matched as typed. */
export function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ── Visibility ───────────────────────────────────────────────────────────────

async function reviewAudience(tenantId: string): Promise<ReviewPreviewAudience> {
  try {
    return parseReviewPreviewAudience(await getTenantSetting(REVIEW_PREVIEW_SETTING_KEY, tenantId));
  } catch (err) {
    // The parser's default is the narrower audience (president only).
    console.error("[mcp] review audience read failed, using default:", err);
    return parseReviewPreviewAudience(null);
  }
}

const SERVABLE_STATUSES: MeetingStatus[] = ["PUBLISHED", "REVIEW", "DRAFT"];

/** The statuses this person may read, by the app's own detail gate. ARCHIVED is never served. */
export function readableStatuses(
  role: McpCaller["user"]["role"],
  audience: ReviewPreviewAudience
): MeetingStatus[] {
  return SERVABLE_STATUSES.filter((s) => !meetingHiddenFromViewer(s, { role }, audience));
}

async function callerStatuses(caller: McpCaller): Promise<MeetingStatus[]> {
  return readableStatuses(caller.user.role, await reviewAudience(caller.tenantId));
}

function todayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function logSend(
  caller: McpCaller,
  tool: string,
  ids: { meetingId?: string | null; agendaItemId?: string | null },
  redacted: boolean
): Promise<void> {
  await recordDisclosure({
    tenantId: caller.tenantId,
    event: "ai_sent",
    aiConsent: true,
    actorUserId: caller.user.id,
    actorLabel: caller.user.email,
    meetingId: ids.meetingId ?? null,
    agendaItemId: ids.agendaItemId ?? null,
    wasPrivate: false,
    provider: "mcp-connector",
    model: null,
    detail: `mcp:${tool} public-fields ${redacted ? "redacted" : "verbatim"} token=${caller.tokenId}`,
  });
}

/**
 * Whether text from a meeting in this status is redacted before it leaves.
 * Only PUBLISHED is public notice; everything else is a working copy.
 */
export function redactsForStatus(status: string): boolean {
  return status !== "PUBLISHED";
}

/**
 * The texts as they may be sent: verbatim for PUBLISHED meetings, redacted for
 * the rest. The texts that need it are redacted in one batch, so a mixed list
 * (meetings, search results) costs at most one redaction pass.
 */
export async function textsForRelease(
  entries: { text: string; status: string }[],
  tenantId: string
): Promise<{ texts: string[]; redacted: boolean }> {
  const needs = entries.map((e) => redactsForStatus(e.status));
  const toRedact = entries.filter((_, n) => needs[n]).map((e) => e.text);
  if (toRedact.length === 0) return { texts: entries.map((e) => e.text), redacted: false };
  const redacted = await redactBoardTexts(toRedact, tenantId);
  let next = 0;
  return {
    texts: entries.map((e, n) => (needs[n] ? redacted[next++] : e.text)),
    redacted: true,
  };
}

// ── Tools ────────────────────────────────────────────────────────────────────

async function listMeetings(caller: McpCaller, args: Record<string, unknown>): Promise<McpToolOutput> {
  const when = args.when ?? "upcoming";
  if (when !== "upcoming" && when !== "past" && when !== "all") {
    throw new McpToolError("when must be upcoming, past or all");
  }
  const limit = parseLimit(args.limit);
  const statuses = await callerStatuses(caller);
  const db = await getTenantDb(caller.tenantId);
  const today = todayIso();
  const columns = { id: true, title: true, date: true, time: true, location: true, status: true } as const;
  const readable = inArray(meetingsTable.status, statuses);

  const [upcoming, past] = await Promise.all([
    when === "past"
      ? []
      : db.query.meetings.findMany({
          where: and(readable, gte(meetingsTable.date, today)),
          orderBy: [asc(meetingsTable.date)],
          limit,
          columns,
        }),
    when === "upcoming"
      ? []
      : db.query.meetings.findMany({
          where: and(readable, lt(meetingsTable.date, today)),
          orderBy: [desc(meetingsTable.date)],
          limit,
          columns,
        }),
  ]);
  const rows = [...upcoming, ...past].slice(0, limit);
  const { texts: titles, redacted } = await textsForRelease(
    rows.map((m) => ({ text: m.title, status: m.status })),
    caller.tenantId
  );
  await logSend(caller, "list_meetings", {}, redacted);
  return {
    today,
    meetings: rows.map((m, n) => ({
      id: m.id,
      date: m.date,
      time: m.time,
      title: titles[n],
      location: m.location,
      status: m.status,
    })),
  };
}

async function loadReadableMeeting(caller: McpCaller, meetingId: string) {
  const db = await getTenantDb(caller.tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { id: true, title: true, date: true, time: true, location: true, status: true },
  });
  if (!meeting) return null;
  if (!(await callerStatuses(caller)).includes(meeting.status as MeetingStatus)) return null;
  return meeting;
}

async function getAgenda(caller: McpCaller, args: Record<string, unknown>): Promise<McpToolOutput> {
  const meetingId = parseId(args.meeting_id, "meeting_id");
  const meeting = await loadReadableMeeting(caller, meetingId);
  if (!meeting) throw new McpToolError("Meeting not found");
  const db = await getTenantDb(caller.tenantId);

  const sectionRows = aiVisibleSections(
    await db.query.sections.findMany({
      where: eq(sectionsTable.meetingId, meetingId),
      orderBy: [asc(sectionsTable.sortOrder)],
      columns: { id: true, title: true, isPrivate: true },
    })
  );
  const itemRows = sectionRows.length
    ? aiVisibleItems(
        await db.query.agendaItems.findMany({
          where: inArray(agendaItemsTable.sectionId, sectionRows.map((s) => s.id)),
          orderBy: [asc(agendaItemsTable.sortOrder)],
          columns: { id: true, sectionId: true, title: true, isPrivate: true },
        })
      )
    : [];

  const { texts, redacted } = await textsForRelease(
    [meeting.title, ...sectionRows.map((s) => s.title), ...itemRows.map((i) => i.title)].map((text) => ({
      text,
      status: meeting.status,
    })),
    caller.tenantId
  );
  const sectionTitles = texts.slice(1, 1 + sectionRows.length);
  const itemTitles = new Map(itemRows.map((i, n) => [i.id, texts[1 + sectionRows.length + n]]));

  await logSend(caller, "get_agenda", { meetingId }, redacted);
  return {
    meeting: {
      id: meeting.id,
      title: texts[0],
      date: meeting.date,
      time: meeting.time,
      location: meeting.location,
      status: meeting.status,
    },
    sections: sectionRows.map((s, n) => ({
      title: sectionTitles[n],
      items: itemRows
        .filter((i) => i.sectionId === s.id)
        .map((i) => ({ id: i.id, title: itemTitles.get(i.id) })),
    })),
  };
}

async function getAgendaItem(caller: McpCaller, args: Record<string, unknown>): Promise<McpToolOutput> {
  const itemId = parseId(args.item_id, "item_id");
  const db = await getTenantDb(caller.tenantId);
  // Only the public fields are read at all, so nothing board-only is in memory to leak.
  const item = await db.query.agendaItems.findFirst({
    where: eq(agendaItemsTable.id, itemId),
    columns: {
      id: true,
      sectionId: true,
      title: true,
      description: true,
      recommendedAction: true,
      isPrivate: true,
    },
  });
  if (!item || item.isPrivate) throw new McpToolError("Item not found");
  const section = await db.query.sections.findFirst({
    where: eq(sectionsTable.id, item.sectionId),
    columns: { title: true, isPrivate: true, meetingId: true },
  });
  if (!section || section.isPrivate) throw new McpToolError("Item not found");
  const meeting = await loadReadableMeeting(caller, section.meetingId);
  if (!meeting) throw new McpToolError("Item not found");

  const attachmentRows = aiVisibleAttachments(
    await db.query.attachments.findMany({
      where: eq(attachmentsTable.agendaItemId, itemId),
      orderBy: [asc(attachmentsTable.sortOrder)],
      columns: { fileName: true, isPrivate: true },
    })
  );

  const { texts, redacted } = await textsForRelease(
    [
      meeting.title,
      section.title,
      item.title,
      htmlToPlainText(item.description),
      htmlToPlainText(item.recommendedAction),
      ...attachmentRows.map((a) => a.fileName),
    ].map((text) => ({ text, status: meeting.status })),
    caller.tenantId
  );

  await logSend(caller, "get_agenda_item", { meetingId: meeting.id, agendaItemId: itemId }, redacted);
  return shapePublicItem({
    id: itemId,
    meeting: { id: meeting.id, title: texts[0], date: meeting.date, status: meeting.status },
    section: texts[1],
    title: texts[2],
    description: texts[3],
    recommendedAction: texts[4],
    attachments: texts.slice(5),
  });
}

/** Pure half of get_agenda_item: drops empty fields so the assistant is not told "" means something. */
export function shapePublicItem(input: {
  id: string;
  meeting: { id: string; title: string; date: string; status: string };
  section: string;
  title: string;
  description: string;
  recommendedAction: string;
  attachments: string[];
}): McpToolOutput {
  const out: McpToolOutput = {
    id: input.id,
    title: input.title,
    meeting: input.meeting,
    section: input.section,
  };
  if (input.description) out.description = input.description;
  if (input.recommendedAction) out.recommendedAction = input.recommendedAction;
  out.attachments = input.attachments.map((name) => ({ name }));
  return out;
}

async function searchAgendaItems(caller: McpCaller, args: Record<string, unknown>): Promise<McpToolOutput> {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (query.length < 2 || query.length > 100) {
    throw new McpToolError("query must be 2 to 100 characters");
  }
  const limit = parseLimit(args.limit);
  const statuses = await callerStatuses(caller);
  const db = await getTenantDb(caller.tenantId);

  const rows = await db
    .select({
      id: agendaItemsTable.id,
      title: agendaItemsTable.title,
      meetingId: meetingsTable.id,
      meetingTitle: meetingsTable.title,
      meetingDate: meetingsTable.date,
      meetingStatus: meetingsTable.status,
    })
    .from(agendaItemsTable)
    .innerJoin(sectionsTable, eq(agendaItemsTable.sectionId, sectionsTable.id))
    .innerJoin(meetingsTable, eq(sectionsTable.meetingId, meetingsTable.id))
    .where(
      and(
        ilike(agendaItemsTable.title, likePattern(query)),
        eq(agendaItemsTable.isPrivate, false),
        eq(sectionsTable.isPrivate, false),
        inArray(meetingsTable.status, statuses)
      )
    )
    .orderBy(desc(meetingsTable.date), asc(sectionsTable.sortOrder), asc(agendaItemsTable.sortOrder))
    // Over-fetch: draft/review matches whose words were redacted are dropped below.
    .limit(limit * 3);

  const { texts, redacted } = await textsForRelease(
    rows.flatMap((r) => [
      { text: r.title, status: r.meetingStatus },
      { text: r.meetingTitle, status: r.meetingStatus },
    ]),
    caller.tenantId
  );
  const results = rows.map((r, n) => ({
    id: r.id,
    title: texts[n * 2],
    meeting: { id: r.meetingId, title: texts[n * 2 + 1], date: r.meetingDate, status: r.meetingStatus },
  }));
  await logSend(caller, "search_agenda_items", {}, redacted);
  return { results: matchesAfterRedaction(results, query).slice(0, limit) };
}

/**
 * Keep only results whose REDACTED title still contains the query. The SQL
 * match runs on the stored title, so without this a search for a student's
 * surname would return "Expulsion of [NAME]" from a draft — the title is
 * redacted, but the hit itself confirms the name is on an agenda. A published
 * title is unchanged, so it always passes.
 */
export function matchesAfterRedaction<T extends { title: string }>(results: T[], query: string): T[] {
  const q = query.toLowerCase();
  return results.filter((r) => r.title.toLowerCase().includes(q));
}

// ── Phone briefing ───────────────────────────────────────────────────────────

/** "a number ending in 1234" — the assistant never gets the whole number. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? `your number ending in ${digits.slice(-4)}` : "your number on file";
}

async function callMeAboutMeeting(
  caller: McpCaller,
  args: Record<string, unknown>,
  origin: string
): Promise<McpToolOutput> {
  const meetingId = parseId(args.meeting_id, "meeting_id");
  // The capability gate, allowlist, meeting status and per-meeting switch —
  // the same checks as the "Call me" dialog.
  const access = await checkBriefingAccess(
    { tenantId: caller.tenantId, plan: caller.plan, user: caller.user },
    meetingId
  );
  if (!access.ok) throw new McpToolError(access.error);

  const db = await getTenantDb(caller.tenantId);
  const row = await db.query.users.findFirst({
    where: eq(usersTable.id, caller.user.id),
    columns: { phone: true },
  });
  const phone = normalizePhoneNumber(row?.phone);
  if (!phone) {
    throw new McpToolError(
      "There is no phone number on your BoardDrive account. Open the meeting in BoardDrive and use \"Phone Briefing\" once to save your number; after that you can ask for calls from here."
    );
  }

  const placed = await placeBriefingCall({
    tenantId: caller.tenantId,
    userId: caller.user.id,
    meetingId,
    phone,
    rememberPhone: false,
    origin,
  });
  if (!placed.ok) throw new McpToolError(placed.error);

  await logSend(caller, "call_me_about_meeting", { meetingId }, false);
  return {
    status: "calling",
    message: `BoardDrive is calling ${maskPhone(phone)} now. Calls last up to 20 minutes. Closed-session items are not included, and the call is not recorded.`,
  };
}
