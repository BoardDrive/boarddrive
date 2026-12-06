/**
 * What the phone briefing agent knows and how it may answer.
 *
 * Content boundary — the published agenda's open-session items, with the
 * board-only context a board member reads on those items in the app:
 *   - closed-session sections and private items are dropped
 *     (aiVisibleSections / aiVisibleItems, the same gate the podcast uses);
 *   - every attachment on those items is included, private ones too, with its
 *     description and, when the uploader consented to AI, its summary. Like
 *     the targeted reviews (see aiVisibleAttachments), the audience is already
 *     board-only: `isPrivate` on an attachment usually means "the board sees
 *     this, the public doesn't", while closed session is decided by the
 *     section and item, which stay filtered. Private files are flagged
 *     `boardOnly` so the agent says so;
 *   - the item's Private note (`aiSummary`) is included — every caller is a
 *     board member or admin (see the phone-briefing route);
 *   - the AI board summary (`itemSummary`) is included on the same terms the
 *     app shows it: always to superusers and admins, to board members only once the meeting's
 *     `aiSummaryVisibleToBoard` switch is on.
 * All of it is read through `redactBoardItem` (src/lib/board-context.ts), the
 * same function the item summary and the podcast use, so the agent is told
 * names- and PII-redacted text, exactly as they are.
 * Those two are board-only, and a call goes to whatever number was typed into
 * the dialog — nothing proves the person who answers is the board member. The
 * district chose that trade in the beta; caller verification (a PIN) is the
 * control to add before closed-session content is ever considered.
 *
 * Size: the realtime Gateway caps a single message at 256 KB, so the session
 * instructions carry only an outline (numbers and titles). Detail is fetched
 * one item at a time through `get_agenda_item`, and each result is capped.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  agendaItems as agendaItemsTable,
  attachments as attachmentsTable,
  meetings as meetingsTable,
  sections as sectionsTable,
  users as usersTable,
} from "@/lib/db/schema";
import { aiVisibleItems, aiVisibleSections } from "@/lib/ai-privacy";
import { sectionItemLabel, splitTitle } from "@/lib/agenda-titles";
import { stripHtml } from "@/lib/minutes-motion";
import { redactBoardItem, redactBoardTexts } from "@/lib/board-context";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";

interface BriefingAttachment {
  /** Row id — for find_in_document; never sent to the model. */
  id: string;
  fileName: string;
  /** The description shown under the file in the app (AI-written or typed). */
  description: string | null;
  /** AI summary; present only when the uploader consented to AI analysis. */
  summary: string | null;
  /** A private attachment: board-only, not on the public agenda. */
  boardOnly: boolean;
  /** find_in_document may read it: a stored PDF the uploader let AI read. */
  searchable: boolean;
}

interface BriefingItem {
  /** Row id — for disclosure logging; never sent to the model. */
  id: string;
  /** Spoken handle, e.g. "3-B". Unique within the agenda. */
  ref: string;
  title: string;
  description: string;
  recommendedAction: string;
  /** Board-only: the item's hand-written Private note. */
  privateNote: string | null;
  /** Board-only: the AI board summary, when this caller may see it. */
  boardSummary: string | null;
  attachments: BriefingAttachment[];
}

interface BriefingSection {
  title: string;
  items: BriefingItem[];
}

export interface BriefingAgenda {
  meetingTitle: string;
  /** DRAFT / REVIEW / PUBLISHED: an unpublished agenda can still change. */
  status: string;
  /** YYYY-MM-DD */
  date: string;
  time: string;
  location: string;
  sections: BriefingSection[];
}

/** Calls end on their own well inside the Gateway's 25-minute session cap. */
export const CALL_WRAP_UP_AFTER_SECONDS = 17 * 60;
export const CALL_HANG_UP_AFTER_SECONDS = 20 * 60;

/** Per-tool-result cap, far under the Gateway's 256 KB message limit. */
const MAX_TOOL_OUTPUT_CHARS = 12_000;
const MAX_DESCRIPTION_CHARS = 3_000;
const MAX_ATTACHMENT_SUMMARY_CHARS = 1_200;
const MAX_ATTACHMENT_DESCRIPTION_CHARS = 500;
const MAX_BOARD_NOTE_CHARS = 2_000;

/** The bridge ends the call itself when the model calls this. */
export const END_CALL_TOOL = "end_call";
/** Reads pages of one attachment; run by src/ee/voice/document-search.ts. */
export const FIND_IN_DOCUMENT_TOOL = "find_in_document";

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ── Loading ──────────────────────────────────────────────────────────────────

/**
 * The briefing agenda for one live call, built once and reused by every tool
 * call on it. Building it reads the agenda and runs every item through the PII
 * redactor, and the bridge calls a tool many times a conversation, each on the
 * realtime path between a question and its answer. Keyed by call, so the view
 * is always the one this caller may hear; held for a few minutes, so an edit
 * to the agenda reaches a long call within that window. A miss (another
 * instance, an expired entry) just builds it again.
 */
const CALL_AGENDA_TTL_MS = 5 * 60_000;
const CALL_AGENDA_MAX = 200;
const callAgendas = new Map<string, { expiresAt: number; agenda: Promise<BriefingAgenda | null> }>();

export function loadCallBriefingAgenda(
  callId: string,
  tenantId: string,
  meetingId: string,
  callerUserId: string,
): Promise<BriefingAgenda | null> {
  const key = `${tenantId}:${callId}`;
  const hit = callAgendas.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.agenda;

  const agenda = loadBriefingAgenda(tenantId, meetingId, callerUserId);
  callAgendas.set(key, { expiresAt: Date.now() + CALL_AGENDA_TTL_MS, agenda });
  // Keep only what a result can be trusted for: a failure or a missing
  // meeting is asked again next time.
  agenda.then(
    (a) => { if (!a) callAgendas.delete(key); },
    () => callAgendas.delete(key),
  );
  while (callAgendas.size > CALL_AGENDA_MAX) {
    callAgendas.delete(callAgendas.keys().next().value!);
  }
  return agenda;
}


/** Roles that see the board summary whether or not it is shared with the board. */
const SUMMARY_ADMIN_ROLES: ReadonlySet<string> = new Set(["SUPERUSER", "ADMIN"]);

/**
 * The briefing content for one meeting as one caller may hear it, or null when
 * the meeting does not exist. Takes an explicit tenantId: every caller is a
 * non-request context (Twilio or the bridge), so there is no proxy-signed
 * tenant header to read. `callerUserId` decides whether the board summary is
 * included (see the header).
 */
export async function loadBriefingAgenda(
  tenantId: string,
  meetingId: string,
  callerUserId: string
): Promise<BriefingAgenda | null> {
  const db = await getTenantDb(tenantId);
  const [meeting, caller] = await Promise.all([
    db.query.meetings.findFirst({
      where: eq(meetingsTable.id, meetingId),
      columns: {
        title: true,
        status: true,
        date: true,
        time: true,
        location: true,
        aiSummaryVisibleToBoard: true,
      },
    }),
    db.query.users.findFirst({ where: eq(usersTable.id, callerUserId), columns: { role: true } }),
  ]);
  if (!meeting) return null;
  const includeBoardSummary =
    SUMMARY_ADMIN_ROLES.has(caller?.role ?? "") || meeting.aiSummaryVisibleToBoard;

  const sectionRows = aiVisibleSections(
    await db.query.sections.findMany({
      where: eq(sectionsTable.meetingId, meetingId),
      orderBy: [asc(sectionsTable.sortOrder)],
    })
  );
  const itemRows = sectionRows.length
    ? aiVisibleItems(
        await db.query.agendaItems.findMany({
          where: inArray(
            agendaItemsTable.sectionId,
            sectionRows.map((s) => s.id)
          ),
          orderBy: [asc(agendaItemsTable.sortOrder)],
        })
      )
    : [];
  // Private attachments included on purpose — see the header.
  const attachmentRows = itemRows.length
    ? await db.query.attachments.findMany({
        where: inArray(
          attachmentsTable.agendaItemId,
          itemRows.map((i) => i.id)
        ),
        orderBy: [asc(attachmentsTable.sortOrder)],
      })
    : [];

  // Redacted like every other board tool — same function, same rules (see
  // `redactBoardItem`). The pure shaper below then works on plain, already
  // redacted text. Inside the usage context because the name pass reads this
  // tenant's roster and a webhook has no tenant headers to find it by.
  const redacted = await runWithAiUsageContext({ tenantId, trigger: "workflow" }, () =>
    Promise.all(
      itemRows.map(async (i) => {
        const own = attachmentRows.filter((a) => a.agendaItemId === i.id);
        const ctx = await redactBoardItem(
          {
            title: i.title,
            description: i.description,
            recommendedAction: i.recommendedAction,
            privateNote: i.aiSummary,
            boardSummary: includeBoardSummary ? i.itemSummary : null,
            attachments: own,
          },
          tenantId
        );
        return { i, own, ctx };
      })
    )
  );
  const safeItems = redacted.map(({ i, ctx }) => ({
    ...i,
    title: ctx.title,
    description: ctx.description,
    recommendedAction: ctx.recommendedAction,
    aiSummary: ctx.privateNote || null,
    itemSummary: ctx.boardSummary || null,
  }));
  const safeAttachments = redacted.flatMap(({ own, ctx }) =>
    own.map((a, n) => ({
      ...a,
      fileName: ctx.attachments[n].fileName,
      description: ctx.attachments[n].description || null,
      // Blank unless the uploader consented; buildBriefingAgenda checks again.
      aiSummary: ctx.attachments[n].summary || null,
    }))
  );

  // The titles that frame the items: the meeting's and each section's.
  const [safeMeetingTitle, ...safeSectionTitles] = await runWithAiUsageContext(
    { tenantId, trigger: "workflow" },
    () => redactBoardTexts([meeting.title, ...sectionRows.map((s) => s.title)], tenantId)
  );
  const safeSections = sectionRows.map((s, n) => ({ ...s, title: safeSectionTitles[n] }));

  return buildBriefingAgenda(
    { ...meeting, title: safeMeetingTitle },
    safeSections,
    safeItems,
    safeAttachments,
    { includeBoardSummary }
  );
}

/** Pure half of the loader, so the shaping rules are testable without a DB. */
export function buildBriefingAgenda(
  meeting: { title: string; status: string; date: string; time: string; location: string },
  sectionRows: { id: string; title: string }[],
  itemRows: {
    id: string;
    sectionId: string;
    title: string;
    description: string;
    recommendedAction: string;
    aiSummary: string | null;
    itemSummary: string | null;
  }[],
  attachmentRows: {
    id: string;
    agendaItemId: string | null;
    fileName: string;
    mimeType: string;
    driveFileId: string | null;
    storageKey: string | null;
    description: string | null;
    isPrivate: boolean;
    aiConsent: boolean;
    aiSummary: string | null;
  }[],
  options: { includeBoardSummary: boolean }
): BriefingAgenda {
  const usedRefs = new Set<string>();
  const sections = sectionRows.map((s, sIndex) => ({
    title: s.title,
    items: itemRows
      .filter((i) => i.sectionId === s.id)
      .map((i, iIndex) => {
        let ref = itemRef(s.title, i.title, sIndex, iIndex);
        // Titles are free text; a duplicated number must not make an item
        // unreachable by its spoken handle.
        while (usedRefs.has(ref)) ref = `${ref}′`;
        usedRefs.add(ref);
        return {
          id: i.id,
          ref,
          title: splitTitle(i.title).name || i.title,
          description: clip(stripHtml(i.description), MAX_DESCRIPTION_CHARS),
          recommendedAction: stripHtml(i.recommendedAction),
          // The Private note is TipTap HTML like the description.
          privateNote: boardText(i.aiSummary),
          boardSummary: options.includeBoardSummary ? boardText(i.itemSummary) : null,
          attachments: attachmentRows
            .filter((a) => a.agendaItemId === i.id)
            .map((a) => {
              const description = a.description ? stripHtml(a.description) : "";
              return {
                id: a.id,
                fileName: a.fileName,
                description: description
                  ? clip(description, MAX_ATTACHMENT_DESCRIPTION_CHARS)
                  : null,
                // aiSummary is only ever written after consent; check again
                // rather than trust that invariant from here.
                summary:
                  a.aiConsent && a.aiSummary
                    ? clip(a.aiSummary, MAX_ATTACHMENT_SUMMARY_CHARS)
                    : null,
                boardOnly: a.isPrivate,
                searchable:
                  a.aiConsent &&
                  isPdf(a.mimeType, a.fileName) &&
                  (a.driveFileId !== null || a.storageKey !== null),
              };
            }),
        };
      }),
  }));
  return {
    meetingTitle: meeting.title,
    status: meeting.status,
    date: meeting.date,
    time: meeting.time,
    location: meeting.location,
    sections,
  };
}

function isPdf(mimeType: string, fileName: string): boolean {
  return mimeType === "application/pdf" || /\.pdf$/i.test(fileName);
}

function boardText(value: string | null): string | null {
  const text = value ? stripHtml(value) : "";
  return text ? clip(text, MAX_BOARD_NOTE_CHARS) : null;
}

/** "3. Finance" + "B. Budget" → "3-B"; falls back to position when untitled. */
function itemRef(sectionTitle: string, itemTitle: string, sIndex: number, iIndex: number): string {
  const label = sectionItemLabel(sectionTitle, itemTitle);
  const m = label.match(/^(\d+-[A-Z]+)\./);
  if (m) return m[1];
  const sectionNumber = splitTitle(sectionTitle).prefix || String(sIndex + 1);
  return `${sectionNumber}-${iIndex + 1}`;
}

// ── Session instructions ─────────────────────────────────────────────────────

function spokenDate(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

function agendaOutline(agenda: BriefingAgenda): string {
  return agenda.sections
    .map((s) => {
      const items = s.items.map((i) => `  ${i.ref}: ${i.title}`).join("\n");
      return items ? `${s.title}\n${items}` : s.title;
    })
    .join("\n");
}

export function buildBriefingInstructions(args: {
  agenda: BriefingAgenda;
  districtName: string;
  callerFirstName: string;
  /** Today as YYYY-MM-DD, so a meeting that already happened is described as one. */
  today: string;
}): string {
  const { agenda, districtName, callerFirstName, today } = args;
  const when = [spokenDate(agenda.date), agenda.time].filter(Boolean).join(" at ");
  const where = agenda.location ? `, at ${agenda.location}` : "";
  // A past meeting is a normal thing to ask about (and how the beta is being
  // tested), but the agent only has the agenda — not minutes, votes or what was
  // said — so it must not talk as though it knows how things turned out.
  const unpublished =
    agenda.status === "PUBLISHED"
      ? ""
      : ` This agenda is still a ${agenda.status === "DRAFT" ? "draft" : "preview, not yet published"} and may change before it is published; say so if it comes up, and do not describe it as the published agenda.`;
  const purpose =
    agenda.date < today
      ? `They asked about the meeting "${agenda.meetingTitle}", which already took place on ${when}${where}. You have its published agenda only — not the minutes, votes, or what was said. If they ask how something turned out, say you only have the agenda and suggest the approved minutes.${unpublished}`
      : `They asked for this call to prepare for the meeting "${agenda.meetingTitle}" on ${when}${where}.${unpublished}`;
  return `You are the agenda briefing assistant for the ${districtName || "school district"} board of education, speaking on a phone call with ${callerFirstName || "a board member"}. ${purpose}

How to talk:
- This is a phone call. Keep each answer to a few short sentences, then stop and let them respond. Offer more detail rather than reading it all out.
- Say numbers and dollar amounts naturally. Refer to items by their number and a short name, like "item 3-B, the transportation contract".
- Start by greeting them by name, saying which meeting this is about, and asking whether they want a quick overview or have a specific item in mind.

What you know:
- The published agenda for this one meeting. The outline is below. For an item's description, recommended action, board summary, Private note, or its attachments' descriptions and summaries, call get_agenda_item — never guess at details you have not fetched.
- The board summary, Private note, and attachments marked boardOnly are board-only context prepared by district staff. Use them to explain an item, and say when something comes from one of them rather than the public agenda.
- Each attachment's description and summary come with get_agenda_item. When they ask something those don't answer and the attachment is marked searchable, say you'll check the document, then call ${FIND_IN_DOCUMENT_TOOL} with their question. Answer from the pages it returns and say the page number, like "page 12 of the contract says…". If it finds nothing, say the document doesn't seem to cover it; never guess. For a file that isn't searchable, point them to the board packet.
- If something is not in the agenda, say you don't have it and suggest they ask the superintendent's office. Do not invent facts, figures, or history.
- You cannot see closed-session material. If asked, say closed-session items are not available on this call.

Rules you must follow:
- Explain what the agenda says; never recommend how they should vote or argue for a side.
- Board members must deliberate in public meetings. Never tell them what other board members think, have asked, or said, and do not relay a message to another board member. If they want to share a view with colleagues, remind them that belongs in the public meeting.
- If they say goodbye or are finished, say a brief goodbye and call ${END_CALL_TOOL}.
- Calls are limited to about twenty minutes.

Agenda outline:
${agendaOutline(agenda)}`;
}

/**
 * Appended to the session instructions by the bridge at
 * CALL_WRAP_UP_AFTER_SECONDS. Appended, never sent as per-response
 * instructions: those replace the session instructions for that turn, which
 * would drop every rule above. The opening line needs no such message — the
 * session instructions already say how to open.
 */
export const WRAP_UP_INSTRUCTIONS =
  "The call is almost out of time. Finish your current point in a sentence or two, tell them the call will end in a few minutes, and ask if there is one last thing they need.";

// ── Tools ────────────────────────────────────────────────────────────────────

export interface RealtimeToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const BRIEFING_TOOLS: RealtimeToolDefinition[] = [
  {
    type: "function",
    name: "get_agenda_item",
    description:
      "Fetch one agenda item's details: description, recommended action, the board summary and Private note when there are any, and each attachment's description and summary (boardOnly marks a private attachment). Pass the item number from the outline (like \"3-B\") or a few words from its title.",
    parameters: {
      type: "object",
      properties: {
        item: { type: "string", description: "Item number such as 3-B, or words from the title." },
      },
      required: ["item"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "search_agenda",
    description:
      "Find agenda items that mention a topic (a vendor, a school, a dollar amount, a policy number). Returns matching item numbers and titles.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: FIND_IN_DOCUMENT_TOOL,
    description:
      "Look inside one attachment for the pages that answer a question, when its description and summary don't. Only for attachments marked searchable. Takes a few seconds, so tell the caller you're checking first. Returns page text with page numbers — the whole document when it is short, otherwise the pages likely to answer — or found: false.",
    parameters: {
      type: "object",
      properties: {
        item: { type: "string", description: "Item number such as 3-B, or words from the title." },
        file: { type: "string", description: "The attachment's file name, or words from it." },
        question: { type: "string", description: "What the caller wants to know, in their words." },
      },
      required: ["item", "question"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: END_CALL_TOOL,
    description: "End the phone call. Call this only after saying goodbye.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
];

function allItems(agenda: BriefingAgenda): (BriefingItem & { sectionTitle: string })[] {
  return agenda.sections.flatMap((s) => s.items.map((i) => ({ ...i, sectionTitle: s.title })));
}

/** "3b", "3.B", "3 - b", "item 3B" → "3-B". */
function normalizeRef(input: string): string {
  const m = input
    .toUpperCase()
    .replace(/^ITEM\s+/, "")
    .match(/^(\d+)\s*[-.\s]?\s*([A-Z]+|\d+)$/);
  return m ? `${m[1]}-${m[2]}` : input.trim().toUpperCase();
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9$]+/)
    .filter((w) => w.length > 2);
}

export function scoreMatch(query: string, haystack: string): number {
  const hay = haystack.toLowerCase();
  return words(query).filter((w) => hay.includes(w)).length;
}

export function findAgendaItem(agenda: BriefingAgenda, query: string) {
  const items = allItems(agenda);
  const ref = normalizeRef(query);
  const byRef = items.find((i) => i.ref.toUpperCase() === ref);
  if (byRef) return byRef;
  let best: (typeof items)[number] | null = null;
  let bestScore = 0;
  for (const item of items) {
    const score = scoreMatch(query, item.title);
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Run one briefing tool against the agenda. Returns the JSON string the
 * realtime model receives as the function-call output. Never throws on bad
 * model input — a malformed call gets an error the model can recover from.
 */
export function runBriefingTool(agenda: BriefingAgenda, name: string, rawArgs: string): string {
  let args: Record<string, unknown> = {};
  try {
    const parsed = rawArgs ? JSON.parse(rawArgs) : {};
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch {
    return JSON.stringify({ error: "Arguments were not valid JSON." });
  }

  if (name === "get_agenda_item") {
    const query = typeof args.item === "string" ? args.item : "";
    const item = query ? findAgendaItem(agenda, query) : null;
    if (!item) {
      return JSON.stringify({
        error: `No public agenda item matches "${query}". Check the outline for the item number.`,
      });
    }
    return clip(
      JSON.stringify({
        item: item.ref,
        section: item.sectionTitle,
        title: item.title,
        description: item.description || "(no description)",
        recommendedAction: item.recommendedAction || "(none)",
        ...(item.boardSummary ? { boardSummary: item.boardSummary } : {}),
        ...(item.privateNote ? { privateNote: item.privateNote } : {}),
        attachments: item.attachments.map((a) => ({
          file: a.fileName,
          ...(a.boardOnly ? { boardOnly: true } : {}),
          ...(a.searchable ? { searchable: true } : {}),
          ...(a.description ? { description: a.description } : {}),
          summary: a.summary ?? "(no summary available; the document itself is in the board packet)",
        })),
      }),
      MAX_TOOL_OUTPUT_CHARS
    );
  }

  if (name === "search_agenda") {
    const query = typeof args.query === "string" ? args.query : "";
    const matches = allItems(agenda)
      .map((i) => ({
        i,
        score: scoreMatch(
          query,
          [
            i.title,
            i.description,
            i.boardSummary ?? "",
            i.privateNote ?? "",
            i.recommendedAction,
            ...i.attachments.map((a) => `${a.fileName} ${a.description ?? ""} ${a.summary ?? ""}`),
          ].join(" ")
        ),
      }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((m) => ({ item: m.i.ref, title: m.i.title }));
    return JSON.stringify(matches.length ? { matches } : { matches: [], note: "Nothing on the public agenda mentions that." });
  }

  if (name === END_CALL_TOOL) {
    return JSON.stringify({ ok: true });
  }

  return JSON.stringify({ error: `Unknown tool "${name}".` });
}

// ── Session config ───────────────────────────────────────────────────────────

/**
 * The provider-neutral realtime session config (@ai-sdk/provider's
 * RealtimeModelV4SessionConfig) the bridge sends as its first message.
 *
 * Audio formats are NOT set here — they are a property of the phone line, so
 * the bridge owns them. Everything about content and disclosure is set here,
 * where the privacy rules live, and the bridge forwards it untouched.
 *
 * No `providerOptions` here: the zero-retention flags are pinned when the
 * client secret is minted (gateway-realtime.ts), and the Gateway rejects them
 * in the start frame of a client-secret session, ending the call.
 */
export function buildBriefingSessionConfig(args: {
  instructions: string;
  voice: string | null;
  /** Defaults to the briefing tools; other call kinds pass their own. */
  tools?: RealtimeToolDefinition[];
}) {
  return {
    instructions: args.instructions,
    ...(args.voice ? { voice: args.voice } : {}),
    outputModalities: ["audio"],
    // threshold above the 0.5 default: on a speakerphone the agent's own voice
    // and room noise tripped VAD, which reads as the caller interrupting — the
    // reply is cut off and started over. silenceDurationMs stays at 600 since
    // every extra millisecond there is added to every turn.
    turnDetection: { type: "server-vad", threshold: 0.6, silenceDurationMs: 600 },
    tools: args.tools ?? BRIEFING_TOOLS,
  };
}
