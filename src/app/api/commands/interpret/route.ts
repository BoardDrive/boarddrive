/**
 * POST /api/commands/interpret — read one typed sentence into a proposal.
 *
 * This route never writes. It reads a sentence, asks the model which of the
 * caller's permitted commands it names, resolves the words to real ids against
 * what the caller can already see, and returns something for them to confirm.
 * The write happens in /api/commands/execute, after they say yes, behind its
 * own full set of checks.
 *
 * The gate order matters and is the usual one: auth, then capability, then
 * quota — so a request that was never going to be allowed does not spend the
 * district's AI budget on its way to a 403. The quota gate sits lower than the
 * others because only half the turns reach a model: answering "which meeting?"
 * re-uses the previous turn's reading and costs nothing.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, type AuthenticatedUser } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { getTenantSetting } from "@/lib/settings";
import { getCommandCandidateMeetings, getMeetingById } from "@/lib/db/queries";
import { commandsForRole } from "@/lib/commands/registry";
import { canCreateItem, canViewPrivateSection } from "@/lib/permissions";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import { searchTopics } from "@/lib/help/registry-server";
import { proEnabled } from "@/lib/config";
import {
  buildPlan,
  matchItemMentionedInText,
  sanitiseParsedCommand,
  selectCandidateMeetings,
  toIsoDate,
  type ItemMentionCandidate,
  type MeetingCandidate,
  type SectionCandidate,
} from "@/lib/commands/resolve";
import type {
  CommandProposal,
  CommandRunMeta,
  ParsedCommand,
  ResolvedArgs,
} from "@/lib/commands/types";
import { interpretCommand } from "@/ee";
import { COMMAND_UTTERANCE_MAX_CHARS } from "@/lib/constants";
import type { Role } from "@/lib/types";

export const maxDuration = 30;

/** Shared with the composer so the box and this check cannot disagree. */
const MAX_UTTERANCE_CHARS = COMMAND_UTTERANCE_MAX_CHARS;
const MAX_HISTORY = 6;
/** Section titles sent as vocabulary. Districts reuse a handful of headings
 *  across every agenda, so the deduped list is far shorter than this in
 *  practice; the cap is only there to bound a pathological corpus. */
const MAX_SECTION_TITLES = 40;

interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

function parseHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is HistoryTurn =>
        !!t &&
        typeof t === "object" &&
        ((t as HistoryTurn).role === "user" || (t as HistoryTurn).role === "assistant") &&
        typeof (t as HistoryTurn).content === "string"
    )
    .slice(-MAX_HISTORY)
    .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_UTTERANCE_CHARS) }));
}

/**
 * Answers already given in this exchange, carried forward.
 *
 * Read defensively and narrowly — these come back from the browser, so each
 * field is type-checked and nothing else is copied across. They are only ever
 * *hints* to the resolver, which re-checks every id against the caller's own
 * visible rows, and the executor re-checks them again against the database.
 */
function parsePrior(raw: unknown): ResolvedArgs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown, max = 500): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : undefined;
  const out: ResolvedArgs = {};
  const meetingId = str(obj.meetingId, 64);
  const sectionId = str(obj.sectionId, 64);
  const title = str(obj.title);
  const date = str(obj.date, 10);
  const time = str(obj.time, 20);
  const location = str(obj.location);
  if (meetingId) out.meetingId = meetingId;
  if (sectionId) out.sectionId = sectionId;
  if (title) out.title = title;
  if (date) out.date = date;
  if (time) out.time = time;
  if (location) out.location = location;
  return out;
}

/**
 * When nothing in the closed verb set answers a sentence, fall back to the
 * same corpus Help already answers questions from — "Show me" and "Watch
 * video" instead of a dead end. Spends no model call and no quota: this only
 * ever runs after something else has already decided the sentence is
 * `unknown`.
 *
 * `searchTopics` applies its own relevance bar (a topic scores 0 and is
 * dropped unless it genuinely matched something in the sentence) — the same
 * bar `/api/help/ask` trusts, so this doesn't invent a second one.
 *
 * The item-name mention is spliced onto the model's own explanation rather
 * than replacing it, so a specific "I can only do X, not Y" reply survives
 * even when an item was also recognised in the sentence.
 */
async function withHelpFallback(
  proposal: CommandProposal,
  utterance: string,
  user: AuthenticatedUser,
  focusMeetingId: string | null,
  tenantId: string | null
): Promise<CommandProposal> {
  if (proposal.kind !== "unknown" || !utterance) return proposal;

  const plan = await getTenantPlan().catch(() => "DEFAULT" as const);
  // `tools` gates which topics searchTopics is even allowed to consider
  // (isTopicVisible), so it has to be in hand before ranking runs — only the
  // meeting fetch (unrelated to the audience) can run alongside it.
  const [tools, meeting] = await Promise.all([
    getToolsVisibilityConfig(tenantId),
    focusMeetingId ? getMeetingById(focusMeetingId, user).catch(() => null) : Promise.resolve(null),
  ]);
  const audience = { role: user.role as Role, isProEnabled: proEnabled(plan), tools };
  const ranked = await searchTopics(utterance, audience).catch(() => []);
  const top = ranked[0];

  const items: ItemMentionCandidate[] = meeting
    ? meeting.sections.flatMap((s) => s.items.map((i) => ({ id: i.id, title: i.title })))
    : [];
  const mentioned = matchItemMentionedInText(items, utterance);

  const message = mentioned
    ? `${proposal.message} I think you mean **${mentioned.title}** — open it, then ask me again.`
    : proposal.message;

  if (!top || (!top.tour && !top.hasVideo)) {
    return { ...proposal, message };
  }
  return {
    ...proposal,
    message,
    helpTopic: {
      id: top.id,
      title: top.title,
      tourTarget: top.tour?.target,
      tourOpenTrigger: top.tour?.openTrigger,
      hasVideo: !!top.hasVideo,
    },
  };
}

export async function POST(request: NextRequest) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  const gate = await requireFeature("commandBarEnabled");
  if (gate) return gate;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const utterance = typeof body.utterance === "string" ? body.utterance.trim() : "";
  // `parsed` present means this is an answer to a question the panel asked, not
  // a new instruction — see sanitiseParsedCommand.
  const isSlotFill = !!body.parsed;
  if (!utterance && !isSlotFill) {
    return NextResponse.json({ error: "utterance is required" }, { status: 400 });
  }
  if (utterance.length > MAX_UTTERANCE_CHARS) {
    return NextResponse.json(
      { error: `Keep it under ${MAX_UTTERANCE_CHARS} characters.` },
      { status: 400 }
    );
  }

  const role = result.user.role as Role;
  const tenantId = await getTenantId().catch(() => null);
  // Read this early: it has to be available to every branch that can answer
  // `unknown`, not just the one after a model actually ran.
  const focusMeetingId = typeof body.meetingId === "string" ? body.meetingId : null;

  const verbs = commandsForRole(role);
  if (verbs.length === 0) {
    const proposal = await withHelpFallback(
      { kind: "unknown", message: "Your role doesn't have anything I can do from here yet." },
      utterance,
      result.user,
      focusMeetingId,
      tenantId
    );
    return NextResponse.json({ proposal });
  }

  const today = toIsoDate(new Date());

  // The meetings this caller may see, near today. Note what the status filter
  // does and does not hide: a private section keeps its TITLE (a public agenda
  // lists "Closed Session") and loses its contents, and the contents are not
  // fetched at all here. So a title reaching the prompt is not a leak, and
  // nothing inside one ever does.
  //
  // Narrowed to a window around today rather than the head of the list: an
  // ascending archive taken from the front hands a district with any history
  // its oldest meetings and hides every upcoming one.
  //
  // That narrowing now happens in the database. This used to call
  // getAllMeetings(), which loads the district's ENTIRE agenda history with
  // every section, item and attachment, to keep about two dozen meetings' worth
  // of titles — nothing below reads an item or an attachment. The cost grew
  // with every meeting a district ever held, on every command anyone typed.
  const visible = await getCommandCandidateMeetings(result.user, today);
  const meetings: MeetingCandidate[] = selectCandidateMeetings(
    visible.map((m) => ({ id: m.id, title: m.title, date: m.date, status: m.status })),
    today
  );

  const sectionsByMeeting = new Map<string, SectionCandidate[]>(
    visible.map((m) => [
      m.id,
      (m.sections ?? [])
        // Closed-session section titles are part of the vocabulary for the
        // people who can see those sections (so "add an item to closed session"
        // resolves), and for nobody else: the model's replies come back to the
        // caller, so a title they cannot see must never reach it. The candidate
        // query returns every section; this is where the caller's view applies.
        .filter((s) => s.isPrivate !== true || canViewPrivateSection(result.user))
        .map((s) => ({
          id: s.id,
          title: s.title,
          meetingId: m.id,
          isPrivate: s.isPrivate === true,
        })),
    ])
  );

  const [defaultTime, defaultLocation] = await Promise.all([
    tenantId
      ? getTenantSetting("defaultMeetingTime", tenantId).catch(() => null)
      : Promise.resolve(null),
    tenantId
      ? getTenantSetting("defaultLocation", tenantId).catch(() => null)
      : Promise.resolve(null),
  ]);

  // Section titles the model can recognise as section titles.
  //
  // These were previously scoped to the meeting in view, which meant the panel
  // sent none at all from the dashboard — where most commands are typed. Same
  // failure the help ranker had: a thin context makes the model guess which
  // part of "add an item to discussion next week" is a section name, and the
  // request lands on `unknown` for want of vocabulary it was never shown.
  //
  // So: the meeting in view first when there is one, then pad with the section
  // names of the other meetings the user can see. Districts reuse the same
  // handful of headings across every agenda, so the padded list is short.
  // Titles are the caller's own privacy-filtered set either way (see the filter
  // where `sectionsByMeeting` is built) — a private section they cannot view is
  // neither listed nor matchable.
  const sectionVocabulary: string[] = [];
  const seenTitles = new Set<string>();
  const collect = (titles: readonly SectionCandidate[] | undefined) => {
    for (const s of titles ?? []) {
      const key = s.title.trim().toLowerCase();
      if (!key || seenTitles.has(key)) continue;
      seenTitles.add(key);
      sectionVocabulary.push(s.title);
    }
  };
  if (focusMeetingId) collect(sectionsByMeeting.get(focusMeetingId));
  for (const m of meetings) {
    if (sectionVocabulary.length >= MAX_SECTION_TITLES) break;
    if (m.id !== focusMeetingId) collect(sectionsByMeeting.get(m.id));
  }

  const allowed = new Set(verbs.map((v) => v.id));

  // Answering a question the panel asked is slot-filling, not interpretation:
  // the command and the words behind it were settled on the previous turn, and
  // the option the user clicked was a label, not an instruction. Re-reading
  // "Regular Board Meeting" as a fresh sentence loses the command entirely —
  // so re-use the earlier reading, and charge neither the model nor the quota.
  const echoed = body.parsed ? sanitiseParsedCommand(body.parsed, allowed) : null;

  let parsed: ParsedCommand[] | null = echoed ? [echoed] : null;
  // Absent on a slot-fill turn: nothing was asked of a model, so there is no
  // model, no wait and no price to report — and the panel showing no line is
  // how the reader can tell those turns apart from the ones that cost money.
  let meta: CommandRunMeta | null = null;
  if (!parsed) {
    // A genuinely new instruction. The AI-only gates live here so a
    // disambiguation click never spends the district's daily allowance.
    const quota = await requireAiQuota();
    if (quota) return quota;

    const interpretation = await interpretCommand({
      utterance,
      verbs: verbs.map((v) => ({ id: v.id, hint: v.hint, phrasings: v.phrasings })),
      today,
      sectionTitles: sectionVocabulary.slice(0, MAX_SECTION_TITLES),
      // Drawn from the same window, so these are genuinely the next few
      // meetings rather than the oldest rows in the archive.
      upcomingMeetingDates: meetings
        .filter((m) => m.date >= today)
        .slice(0, 8)
        .map((m) => m.date),
      history: parseHistory(body.history),
    });
    parsed = interpretation?.steps ?? null;
    meta = interpretation?.meta ?? null;
  }

  if (!parsed) {
    const proposal = await withHelpFallback(
      { kind: "unknown", message: "I couldn't read that one. Try rephrasing it as a single instruction." },
      utterance,
      result.user,
      focusMeetingId,
      tenantId
    );
    return NextResponse.json({ proposal });
  }

  const built = buildPlan(parsed, {
    meetings,
    sectionsByMeeting,
    defaults: {
      time: defaultTime?.trim() || "19:00",
      // No fallback invented: an unset default becomes a question rather than a
      // guessed address on a public notice.
      location: defaultLocation?.trim() || "",
    },
    // Same predicate the executor applies, so the panel never offers a confirm
    // button for a write that would then be refused.
    canUsePrivateSections: canCreateItem(result.user, true),
    prior: parsePrior(body.prior),
  });
  const proposal = await withHelpFallback(built, utterance, result.user, focusMeetingId, tenantId);

  // `parsed` goes back with the proposal so an answer to a "which one?" can
  // carry the same reading forward instead of being re-interpreted.
  return NextResponse.json({ proposal, parsed: parsed[0] ?? null, meta });
}
