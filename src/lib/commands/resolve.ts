/**
 * Turns a `ParsedCommand` (the model's reading of a sentence) into a
 * `CommandProposal` (something the panel can render and a human can confirm).
 *
 * Everything here is deterministic and pure — it takes candidate rows the
 * caller has already fetched and filtered to what this user may see, and does
 * no I/O of its own. That is the point: the model's contribution ends at the
 * words, and every id comes from matching those words against real rows. A
 * hallucinated meeting id is not "caught" by this module, it is unrepresentable
 * — the model was never asked for one.
 *
 * Client-safe (the panel re-formats dates with the same helpers), and directly
 * unit-testable, which is where the fiddly parts — week windows, section
 * ties — are actually pinned down.
 */
import { MEETING_TYPES, type MeetingType } from "@/lib/types";
import { isDateGranularity } from "./types";
// The help ranker's stemmer, reused rather than reimplemented. It is a pure
// string function with no corpus dependency, and the alternative — a second
// stemmer here — would drift from it. See the note on contentTokens below.
import { stemWord } from "@/lib/help/search";
// Same reason: an item's stored title carries its computed letter prefix
// ("A. Budget Report"), and this is the one function elsewhere that already
// knows how to strip it back off.
import { splitTitle } from "@/lib/agenda-titles";
import type {
  ChoiceOption,
  CommandProposal,
  DateGranularity,
  ParsedCommand,
  PlanStep,
  ResolvedArgs,
} from "./types";

/** The slice of a meeting this module needs. Caller supplies only meetings the
 *  user may see, already status-filtered. */
export interface MeetingCandidate {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  status: string;
}

/**
 * The slice of a section this module needs.
 *
 * A private section's *title* is visible to everyone — `filterSectionsForUser`
 * keeps it and empties its contents, because a public agenda does list "Closed
 * Session" as an item of business. What differs by role is who may put an item
 * inside one, which is why the flag travels with the candidate.
 */
export interface SectionCandidate {
  id: string;
  title: string;
  meetingId: string;
  isPrivate?: boolean;
}

export interface DistrictDefaults {
  /** Settings → Meeting, `defaultMeetingTime`. 24-hour HH:MM. */
  time: string;
  /** Settings → Meeting, `defaultLocation`. */
  location: string;
}

/* ------------------------------------------------------------------ dates */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  // Reject a well-formed string that is not a real day (2026-02-30). Round-trip
  // through the date the app itself would build from it.
  const d = new Date(value + "T00:00:00");
  return !Number.isNaN(d.getTime()) && toIsoDate(d) === value;
}

/** Local-time YYYY-MM-DD. Deliberately not toISOString(), which is UTC and
 *  shifts the day for anyone west of Greenwich. */
export function toIsoDate(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

/** Parse a stored date string without UTC drift — the repo-wide convention. */
export function parseIsoDate(value: string): Date {
  return new Date(value + "T00:00:00");
}

/**
 * Spelled out in full, always. The confirmation card is the only thing standing
 * between a mis-parsed "next Tuesday" and a meeting on the wrong day, so it
 * shows the weekday and the year rather than echoing the user's own phrase.
 */
export function formatFullDate(iso: string): string {
  return parseIsoDate(iso).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** "October 2026" — for a sentence that named a month, not a day. */
export function formatMonth(iso: string): string {
  return parseIsoDate(iso).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export function formatShortDate(iso: string): string {
  return parseIsoDate(iso).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** "19:00" → "7:00 PM". Returns the input unchanged if it isn't HH:MM, since
 *  districts store free-text times ("7:00 PM", "Immediately following"). */
export function formatTime(value: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return value;
  const hours = Number(m[1]);
  const minutes = m[2];
  if (hours > 23 || Number(minutes) > 59) return value;
  const suffix = hours >= 12 ? "PM" : "AM";
  const display = hours % 12 === 0 ? 12 : hours % 12;
  return `${display}:${minutes} ${suffix}`;
}

/** Monday-based week window containing `iso`, as inclusive ISO bounds. */
export function weekBounds(iso: string): { start: string; end: string } {
  const d = parseIsoDate(iso);
  // getDay(): 0 = Sunday. Shift so Monday is 0.
  const offset = (d.getDay() + 6) % 7;
  const start = new Date(d);
  start.setDate(d.getDate() - offset);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { start: toIsoDate(start), end: toIsoDate(end) };
}

/** Inclusive ISO bounds of the calendar month containing `iso`. */
export function monthBounds(iso: string): { start: string; end: string } {
  const d = parseIsoDate(iso);
  const start = new Date(d.getFullYear(), d.getMonth(), 1);
  // Day 0 of the next month is the last day of this one.
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return { start: toIsoDate(start), end: toIsoDate(end) };
}

/* --------------------------------------------------------------- matching */

/**
 * Meetings the user could have meant by a date.
 *
 * `granularity` is what the sentence actually named — a day, a week, or a
 * month — and when present it picks the window directly. That matters most for
 * a month: "the October meeting" anchored at October 1st would, under a week
 * window, match a meeting in late September instead.
 *
 * Without a granularity (an older client, or a model that omitted it) it falls
 * back to the original cascade: exact date, then the containing week.
 *
 * Returning several is a feature: the alternative is picking one, and picking
 * the wrong meeting to write into is exactly the failure this design exists to
 * prevent.
 */
export function matchMeetingsByDate(
  meetings: readonly MeetingCandidate[],
  iso: string,
  granularity?: DateGranularity | null
): MeetingCandidate[] {
  const inRange = (start: string, end: string) =>
    meetings
      .filter((m) => m.date >= start && m.date <= end)
      .sort((a, b) => a.date.localeCompare(b.date));

  // When the interpreter told us how precisely the sentence named a date, use
  // exactly that window. The cascade below is a guess; this is not.
  if (granularity === "month") {
    const { start, end } = monthBounds(iso);
    return inRange(start, end);
  }
  if (granularity === "week") {
    const { start, end } = weekBounds(iso);
    return inRange(start, end);
  }

  const exact = meetings.filter((m) => m.date === iso);
  if (exact.length > 0) return exact;

  // A named day that hits nothing: the user may be a day or two out on when
  // the meeting actually is, so offer that week rather than dead-ending.
  // Deliberately NOT applied when granularity says "day" and an exact match
  // existed above — this is the miss case only.
  const { start, end } = weekBounds(iso);
  return inRange(start, end);
}

/**
 * The meetings a command could plausibly mean, drawn from the district's whole
 * archive.
 *
 * This exists because of a real failure: the route used to pass the first N of
 * `getAllMeetings()`, which is ordered `asc(date)` — so a district with years
 * of history handed the panel its *oldest* meetings and nothing else. "Add an
 * item to the October meeting" was answered with a list from a June three years
 * gone, and the actual upcoming agendas were not merely unranked, they were
 * absent. Nothing downstream could recover from that: the resolver cannot match
 * a meeting it was never given, and the model's date hints were computed from
 * the same wrong slice.
 *
 * So the window is anchored to today and biased forward, because that is what
 * commands are for. A few recent past meetings stay in reach for "the item I
 * forgot to add to last month's agenda", but the cap spends most of itself on
 * what is still editable.
 *
 * @param visible Meetings the caller may see, ascending by date.
 * @param today   YYYY-MM-DD.
 */
export const CANDIDATE_MAX_UPCOMING = 16;
export const CANDIDATE_MAX_PAST = 8;

export function selectCandidateMeetings(
  visible: readonly MeetingCandidate[],
  today: string,
  opts: { maxUpcoming?: number; maxPast?: number } = {}
): MeetingCandidate[] {
  const maxUpcoming = opts.maxUpcoming ?? CANDIDATE_MAX_UPCOMING;
  const maxPast = opts.maxPast ?? CANDIDATE_MAX_PAST;

  const upcoming = visible.filter((m) => m.date >= today).slice(0, maxUpcoming);
  // Most recent first, so the cap keeps the meetings nearest today.
  const past = visible
    .filter((m) => m.date < today)
    .slice(-maxPast)
    .reverse();

  return [...upcoming, ...past];
}

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Words worth matching on — drops the filler that shows up in section names
 * ("Items for Discussion" vs "discussion") and stems the rest.
 *
 * Stemming is what lets a district's "Discussion Items" answer to "discussions"
 * and "Custodial Agreement" to "custodial agreements". Both sides go through
 * the same function, so it only has to be consistent, not linguistically
 * right — the same bargain the help ranker makes.
 */
function contentTokens(value: string): string[] {
  const stop = new Set(["the", "a", "an", "of", "for", "and", "to", "items", "item", "section"]);
  return normalise(value)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && !stop.has(t))
    .map(stemWord);
}

/**
 * Sections the user could have meant by a name.
 *
 * Tiered rather than scored: an exact title wins alone, then prefix, then
 * substring, then every stemmed content word, then any of them. Each tier
 * returns *every* member, so a genuine tie ("Discussion" and "Discussion
 * Items") surfaces as a choice instead of being settled by an arbitrary
 * ordering.
 */
export function matchSections(
  sections: readonly SectionCandidate[],
  name: string
): SectionCandidate[] {
  const needle = normalise(name);
  if (!needle) return [];

  const exact = sections.filter((s) => normalise(s.title) === needle);
  if (exact.length > 0) return exact;

  const prefix = sections.filter((s) => normalise(s.title).startsWith(needle));
  if (prefix.length > 0) return prefix;

  const substring = sections.filter((s) => normalise(s.title).includes(needle));
  if (substring.length > 0) return substring;

  const needleTokens = contentTokens(name);
  if (needleTokens.length === 0) return [];

  // Every content word present, stemmed — "custodial agreements" reaching
  // "Custodial Agreement". Tried before the any-word tier so a precise name
  // is not dragged into a tie by one shared word.
  const allTokens = sections.filter((s) => {
    const titleTokens = new Set(contentTokens(s.title));
    return needleTokens.every((t) => titleTokens.has(t));
  });
  if (allTokens.length > 0) return allTokens;

  return sections.filter((s) => {
    const titleTokens = new Set(contentTokens(s.title));
    return needleTokens.some((t) => titleTokens.has(t));
  });
}

/** The slice of an agenda item this module needs, for the fallback-message
 *  matcher below. Titles only — see `matchItemMentionedInText`. */
export interface ItemMentionCandidate {
  id: string;
  title: string;
}

/** Titles too short to trust as a substring hit — "AI", "Q&A" — which would
 *  false-positive against half the sentences a district types. */
const MIN_MENTION_LENGTH = 4;

/**
 * Best-effort: does exactly one item's title appear, verbatim, somewhere in a
 * whole sentence?
 *
 * This is deliberately not `matchSections`' tiered fuzzy matching — that
 * exists to resolve a name the model already extracted as a standalone
 * candidate ("discussion"). There is no extraction here: this runs over a
 * whole typed sentence ("add an attachment to the budget item") looking for a
 * title mentioned in passing, so a substring hit is the only tier worth
 * trusting — prefix/token-overlap tiers would fire on far too much ordinary
 * prose. Two items both matching, or none, means don't guess: the caller
 * falls back to a generic message rather than naming the wrong one.
 *
 * Matches (and returns) `splitTitle(title).name` rather than the raw stored
 * title — an item's title carries its computed letter ("A. Budget Report"),
 * and nobody dictating a sentence says the letter out loud. Matching the
 * prefix in would mean this never fires on real speech; returning the
 * stripped name is also the friendlier one to show back in a message.
 */
export function matchItemMentionedInText(
  items: readonly ItemMentionCandidate[],
  utterance: string
): ItemMentionCandidate | null {
  const text = normalise(utterance);
  if (!text) return null;
  const matches = items
    .map((i) => ({ id: i.id, title: splitTitle(i.title).name || i.title }))
    .filter((i) => {
      const title = normalise(i.title);
      return title.length >= MIN_MENTION_LENGTH && text.includes(title);
    });
  return matches.length === 1 ? matches[0] : null;
}

/* -------------------------------------------------------------- normalise */

/** Accepts what the model returns for a time and pins it to HH:MM, or drops
 *  it. A junk value falls back to the district default rather than being
 *  written through. */
export function normaliseTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(raw);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (minutes > 59) return null;
  const suffix = m[3]?.toLowerCase();
  if (suffix) {
    if (hours < 1 || hours > 12) return null;
    if (suffix === "pm" && hours !== 12) hours += 12;
    if (suffix === "am" && hours === 12) hours = 0;
  } else if (hours > 23) {
    return null;
  }
  return `${String(hours).padStart(2, "0")}:${m[2]}`;
}

export function normaliseMeetingType(value: unknown): MeetingType | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return (MEETING_TYPES as readonly string[]).includes(upper)
    ? (upper as MeetingType)
    : null;
}

/** Titles are varchar(500) in both tables; trim rather than reject so a long
 *  dictated sentence still lands. */
export function normaliseTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 500);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Re-validate a `ParsedCommand` that has come back from the browser.
 *
 * Answering "which meeting?" is slot-filling, not a new sentence: the command
 * and the words behind it were settled on the previous turn. Rather than send
 * the option's label back through the model — which reads "Regular Board
 * Meeting" as a fresh, meaningless instruction — the panel echoes the reading
 * it was given and the server re-resolves it with one more slot filled.
 *
 * That makes this a trust boundary, so every field goes through the same
 * normalisers the model's own output does, and the command must be one the
 * caller may run. The worst a tampered echo can do is name a different verb
 * the user was already allowed to use, on ids the resolver still checks
 * against their own visible rows and the executor re-checks against the
 * database.
 */
export function sanitiseParsedCommand(
  raw: unknown,
  allowedCommands: ReadonlySet<string>
): ParsedCommand | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const command = obj.command;
  if (typeof command !== "string" || !allowedCommands.has(command)) return null;
  return {
    command: command as ParsedCommand["command"],
    title: normaliseTitle(obj.title),
    meetingDate:
      typeof obj.meetingDate === "string" && isIsoDate(obj.meetingDate)
        ? obj.meetingDate
        : null,
    meetingDateGranularity: isDateGranularity(obj.meetingDateGranularity)
      ? obj.meetingDateGranularity
      : null,
    extraDates: Array.isArray(obj.extraDates)
      ? obj.extraDates.filter((d): d is string => isIsoDate(d))
      : null,
    extraRequest:
      typeof obj.extraRequest === "string" && obj.extraRequest.trim()
        ? obj.extraRequest.trim().slice(0, 200)
        : null,
    sectionName: normaliseTitle(obj.sectionName),
    meetingType: normaliseMeetingType(obj.meetingType),
    time: normaliseTime(obj.time),
    location: normaliseTitle(obj.location),
    reply: null,
  };
}

/** Most meetings one command may create. A district approving its annual
 *  calendar names ~12; beyond that the sentence is almost certainly not what
 *  it appears to be, and a confirmation card nobody reads is not a safeguard. */
export const MAX_DATES_PER_COMMAND = 12;

/**
 * Every date a create request named, in order, deduplicated and capped.
 *
 * Returns them sorted so the confirmation card reads as a calendar rather than
 * in whatever order the sentence happened to use.
 */
export function collectDates(
  first: unknown,
  extra: unknown,
  prior?: readonly string[]
): string[] {
  const seen = new Set<string>();
  const push = (value: unknown) => {
    if (isIsoDate(value)) seen.add(value);
  };
  (prior ?? []).forEach(push);
  push(first);
  if (Array.isArray(extra)) extra.forEach(push);
  return [...seen].sort().slice(0, MAX_DATES_PER_COMMAND);
}

/** "Friday, December 25, 2026 · Sunday, January 10, 2027 · …" */
function listDates(dates: readonly string[]): string {
  return dates.map((d) => `**${formatFullDate(d)}**`).join(", ");
}

/**
 * The one-line account of a create-meeting step.
 *
 * Exported because a plan's dates can be narrowed after it is proposed — the
 * reader unticks two of four — and the step's own sentence then has to be
 * rebuilt. Writing that wording twice is how the card and the record start
 * disagreeing about what was about to happen.
 */
export function createMeetingSummary(args: {
  title: string;
  dates: readonly string[];
  time: string;
  location: string;
}): string {
  const { title, dates, time, location } = args;
  return dates.length === 1
    ? `Create **${title}** on ${listDates(dates)} at **${formatTime(time)}**, at ${location}. It'll start as a draft.`
    : // Every date named, so a request the sentence made for three cannot be
      // confirmed as though it were for one.
      `Create **${dates.length} meetings** — ${title}, each at **${formatTime(time)}** at ${location} — on ${listDates(dates)}. They'll start as drafts.`;
}

/* --------------------------------------------------------------- proposal */

export interface ResolveContext {
  /** Meetings this user may see. Callers pass the future-facing slice. */
  meetings: readonly MeetingCandidate[];
  /** Sections of a meeting, keyed by meeting id. Only meetings in `meetings`
   *  need an entry; a missing one reads as "not loaded yet", not "no
   *  sections", so the caller fetches on demand. */
  sectionsByMeeting: ReadonlyMap<string, readonly SectionCandidate[]>;
  defaults: DistrictDefaults;
  /**
   * May this caller create items inside a private section — `canCreateItem`
   * with `isPrivate: true`.
   *
   * The resolver needs it so a STAFF user is never offered a confirm button for
   * a write the executor will refuse. Gating at the proposal is the rule the
   * whole design rests on: never ask someone to confirm something they will
   * then be told they cannot do. Defaults to true so a caller that does not
   * pass it behaves as before; the executor re-checks regardless.
   */
  canUsePrivateSections?: boolean;
  /** Merged-in answers from earlier turns of the same command. */
  prior?: ResolvedArgs;
}

function meetingOptions(meetings: readonly MeetingCandidate[]): ChoiceOption[] {
  return meetings.map((m) => ({
    value: m.id,
    label: m.title,
    detail: `${formatShortDate(m.date)}${m.status === "DRAFT" ? " · Draft" : ""}`,
  }));
}

function sectionOptions(sections: readonly SectionCandidate[]): ChoiceOption[] {
  return sections.map((s) => ({ value: s.id, label: s.title }));
}

/**
 * The two branches that stop and ask, minus the command they belong to —
 * `resolveMeeting` is shared by every command that hangs off a meeting, so it
 * names the slot and lets the caller stamp its own id on the way out.
 */
type PendingSlot =
  | Omit<Extract<CommandProposal, { kind: "needs_input" }>, "command">
  | Omit<Extract<CommandProposal, { kind: "choose" }>, "command">;

/**
 * Resolve a meeting slot, or explain what to ask.
 *
 * Order matters: an answer carried over from an earlier turn (`prior`) is
 * authoritative and skips matching entirely, so answering "which meeting?"
 * once is not re-litigated on the next turn by the same fuzzy date.
 */
function resolveMeeting(
  parsed: ParsedCommand,
  ctx: ResolveContext,
  args: ResolvedArgs
): { ok: true; meeting: MeetingCandidate } | { ok: false; proposal: PendingSlot } {
  const priorId = ctx.prior?.meetingId;
  if (priorId) {
    const found = ctx.meetings.find((m) => m.id === priorId);
    if (found) return { ok: true, meeting: found };
  }

  const candidates = parsed.meetingDate && isIsoDate(parsed.meetingDate)
    ? matchMeetingsByDate(ctx.meetings, parsed.meetingDate, parsed.meetingDateGranularity)
    : [];

  if (candidates.length === 1) return { ok: true, meeting: candidates[0] };

  // Nothing on that date or in its window — offer what there is rather than
  // dead-ending, since the user's sense of "next week" may just be off by one.
  const options = candidates.length > 1 ? candidates : ctx.meetings;
  if (options.length === 0) {
    return {
      ok: false,
      proposal: {
        kind: "needs_input",
        field: "meetingId",
        question:
          "I couldn't find a meeting to add that to. Create the meeting first, then ask me again.",
        args,
      },
    };
  }

  // The date the user actually named, when they named one and nothing matched.
  // Saying "Which meeting?" over a list of September meetings, to someone who
  // asked about December 5th, reads as though those ARE the December matches —
  // and picking one writes to the wrong agenda. Name the miss first.
  const named =
    candidates.length === 0 && parsed.meetingDate && isIsoDate(parsed.meetingDate)
      ? parsed.meetingDate
      : null;
  // Say the miss back at the granularity the sentence used. Answering "the
  // October meeting" with "I don't see a meeting on Thursday, October 1st"
  // puts a date in the user's mouth they never said.
  const missLabel = named
    ? parsed.meetingDateGranularity === "month"
      ? formatMonth(named)
      : parsed.meetingDateGranularity === "week"
        ? `the week of ${formatFullDate(weekBounds(named).start)}`
        : formatFullDate(named)
    : null;

  return {
    ok: false,
    proposal: {
      kind: "choose",
      field: "meetingId",
      question:
        candidates.length > 1
          ? "There's more than one meeting that week. Which one?"
          : named
            ? `I don't see a meeting ${parsed.meetingDateGranularity === "month" ? "in" : "on"} **${missLabel}**. Did you mean one of these?`
            : "Which meeting?",
      options: meetingOptions(options.slice(0, 8)),
      args,
    },
  };
}

/**
 * Build the proposal for a parsed sentence.
 *
 * Every branch is either a question or a fully-specified action — there is no
 * "best effort" path that writes something approximate. When a slot cannot be
 * filled the command stops and asks, which is what makes "or at least start it
 * until it doesn't know what to do next" a defined behaviour rather than a
 * failure mode.
 */
/** Most actions one sentence may chain. Beyond this the request is almost
 *  certainly not what it appears to be, and a plan nobody reads is not a
 *  safeguard. */
export const MAX_PLAN_STEPS = 4;

/**
 * Turn an ordered list of readings into one plan the reader confirms as a
 * whole.
 *
 * The point is the confirmation. "Create a meeting on December 5 and add a
 * section called action" used to confirm the create and quietly lose the rest;
 * now every step is named on one card, and the button says how many there are.
 * Nothing is written until that card is accepted.
 *
 * Two rules make chaining safe rather than clever:
 *
 *  - **A later step may depend on an earlier one, never the reverse.** A step
 *    that needs a meeting an earlier step is about to create carries
 *    `meetingFromStep` instead of an id; the executor substitutes the real one
 *    when it gets there. Nothing invents an id, and the plan is fully
 *    describable before any of it is true.
 *
 *  - **A plan is offered only when every step resolves.** If any step needs a
 *    question answered, the whole plan collapses back to the first step plus a
 *    note naming the rest — exactly the single-step behaviour. Chaining is
 *    best-effort to *offer*, never best-effort to *execute*.
 */
export function buildPlan(
  steps: readonly ParsedCommand[],
  ctx: ResolveContext
): CommandProposal {
  const usable = steps.filter((s) => s.command !== "unknown").slice(0, MAX_PLAN_STEPS);
  if (usable.length === 0) {
    return buildProposal(steps[0] ?? { command: "unknown" }, ctx);
  }
  if (usable.length === 1) return buildProposal(usable[0], ctx);

  const planSteps: PlanStep[] = [];
  // Index of the step that creates the meeting later steps hang off, if any.
  let createStepIndex: number | null = null;
  let createDates: string[] = [];

  for (const step of usable) {
    // A later step inherits the meeting an earlier one creates when it does not
    // name a different date of its own. "…and add a section called action"
    // obviously means the meeting just described; "…and add a section to the
    // September meeting" does not, and says so by naming September.
    const inheritsCreated =
      createStepIndex !== null &&
      step.command !== "create_meeting" &&
      (!step.meetingDate || createDates.includes(step.meetingDate));

    if (inheritsCreated && createDates.length > 1) {
      // One new section cannot belong to three new meetings at once.
      return collapseToFirst(usable, ctx, "I can't tell which of those new meetings that belongs to.");
    }

    const resolved = inheritsCreated
      ? resolveAgainstNewMeeting(step, createStepIndex as number)
      : buildProposal(step, ctx);

    if (resolved.kind !== "ready") {
      // Something in the chain needs a question answered. Fall back rather than
      // half-offer a plan.
      return collapseToFirst(usable, ctx);
    }
    planSteps.push(...resolved.steps);

    if (step.command === "create_meeting") {
      createStepIndex = planSteps.length - 1;
      createDates = resolved.steps[0]?.args.dates ?? [];
    }
  }

  if (planSteps.length === 0) return collapseToFirst(usable, ctx);

  return {
    kind: "ready",
    steps: planSteps,
    summary: planSteps.map((s, i) => `**${i + 1}.** ${s.summary}`).join("\n"),
    confirmLabel: `Do all ${planSteps.length}`,
  };
}

/**
 * Resolve a step whose meeting is the one an earlier step will create.
 *
 * There is no meeting to match against yet, so the section/item name cannot be
 * checked either — a brand-new meeting has whatever sections its template
 * gives it. `add_item` therefore cannot chain: naming a section on an agenda
 * that does not exist would be a guess, and the executor would have to invent
 * one. `add_section` can, because it creates the thing it names.
 */
function resolveAgainstNewMeeting(
  step: ParsedCommand,
  stepIndex: number
): CommandProposal {
  const title = normaliseTitle(step.title) ?? normaliseTitle(step.sectionName);
  if (step.command !== "add_section" || !title) {
    return { kind: "unknown", message: "" };
  }
  const summary = `Add a section called **${title}** to it.`;
  return {
    kind: "ready",
    confirmLabel: "Add section",
    summary,
    steps: [
      { command: "add_section", summary, args: { title, meetingFromStep: stepIndex } },
    ],
  };
}

/** Offer just the first step, naming the rest as not-done. The single-step
 *  path, reached whenever a chain cannot be offered whole. */
function collapseToFirst(
  steps: readonly ParsedCommand[],
  ctx: ResolveContext,
  reason?: string
): CommandProposal {
  const rest = steps
    .slice(1)
    .map((s) => s.title ?? s.sectionName ?? s.command.replace(/_/g, " "))
    .join(", ");
  return buildProposal(
    { ...steps[0], extraRequest: reason ? `${reason} ${rest}`.trim() : rest || null },
    ctx
  );
}

/**
 * The part of the reading a question is NOT asking about, in the user's words.
 *
 * A card that asks "which meeting?" and shows nothing else looks, to the
 * reader, exactly like a card that has forgotten the rest of their sentence —
 * and this panel has already shipped one bug where it genuinely had. Saying
 * what is being held is both a promise to the reader and a standing check on
 * us: if this line ever goes empty on a sentence that said more, something
 * upstream dropped it.
 *
 * Composed from the parsed sentence rather than the resolved args because the
 * point is to echo what the person said, not what we matched it to. The slot
 * being asked about is omitted — repeating the question back is not an echo.
 */
function heldReading(parsed: ParsedCommand, field: keyof ResolvedArgs): string | undefined {
  const pieces: string[] = [];

  if (parsed.command === "add_item") {
    const title = normaliseTitle(parsed.title);
    if (title && field !== "title") pieces.push(`add an item called **${title}**`);
    const section = normaliseTitle(parsed.sectionName);
    if (section && field !== "sectionId") {
      pieces.push(pieces.length > 0 ? `to **${section}**` : `add an item to **${section}**`);
    }
  } else if (parsed.command === "add_section") {
    const title = normaliseTitle(parsed.title) ?? normaliseTitle(parsed.sectionName);
    if (title && field !== "title") pieces.push(`add a section called **${title}**`);
  } else if (parsed.command === "create_meeting") {
    const dates = collectDates(parsed.meetingDate, parsed.extraDates);
    if (dates.length > 0 && field !== "date") {
      pieces.push(
        dates.length === 1
          ? `create a meeting on ${listDates(dates)}`
          : `create **${dates.length} meetings** — ${listDates(dates)}`
      );
    }
  }

  if (pieces.length === 0) return undefined;
  return `I've got the rest: ${pieces.join(" ")}.`;
}

export function buildProposal(
  parsed: ParsedCommand,
  ctx: ResolveContext
): CommandProposal {
  const proposal = buildProposalInner(parsed, ctx);

  // One place where a dropped clause becomes visible, rather than each branch
  // remembering to mention it. A sentence asking for two things gets one of
  // them plus a plain statement of what is being left out — never the first
  // half presented as though it were the whole request.
  const extra = parsed.extraRequest?.trim();
  const note = extra
    ? `I can only do one thing at a time, so I'm not doing this part: "${extra}". Ask me again once this is done.`
    : undefined;

  // A branch that stops and asks also says what it is holding while it waits.
  if (proposal.kind === "needs_input" || proposal.kind === "choose") {
    const held = heldReading(parsed, proposal.field);
    return { ...proposal, ...(held ? { held } : {}), ...(note ? { note } : {}) };
  }
  if (proposal.kind === "ready" && note) return { ...proposal, note };
  return proposal;
}

function buildProposalInner(
  parsed: ParsedCommand,
  ctx: ResolveContext
): CommandProposal {
  if (parsed.command === "unknown") {
    return {
      kind: "unknown",
      message:
        parsed.reply?.trim() ||
        "I didn't catch a command in that. Try something like \"create a board meeting next Tuesday\".",
    };
  }

  const prior = ctx.prior ?? {};

  if (parsed.command === "create_meeting") {
    // Every date the sentence named, plus any answered in an earlier turn.
    // Carried as a list from here down so a three-date request cannot narrow to
    // one without the confirmation card saying so.
    const dates = collectDates(
      isIsoDate(prior.date) ? prior.date : parsed.meetingDate,
      parsed.extraDates,
      prior.dates
    );
    const args: ResolvedArgs = {
      ...(prior.title ? { title: prior.title } : {}),
      ...(dates.length > 0 ? { dates } : {}),
    };
    if (dates.length === 0) {
      return {
        kind: "needs_input",
        command: "create_meeting",
        field: "date",
        question: "What date should the meeting be on?",
        args,
      };
    }

    const type =
      normaliseMeetingType(prior.meetingType) ??
      normaliseMeetingType(parsed.meetingType) ??
      "REGULAR";
    const time = normaliseTime(prior.time) ?? normaliseTime(parsed.time) ?? ctx.defaults.time;
    const location =
      normaliseTitle(prior.location) ?? normaliseTitle(parsed.location) ?? ctx.defaults.location;
    const title =
      normaliseTitle(prior.title) ??
      normaliseTitle(parsed.title) ??
      defaultMeetingTitle(type);

    if (!location) {
      return {
        kind: "needs_input",
        command: "create_meeting",
        field: "location",
        question:
          "Where is it being held? (Set a default in Settings → Meeting and I'll stop asking.)",
        args: { ...args, title, meetingType: type, time },
      };
    }

    const summary = createMeetingSummary({ title, dates, time, location });

    return {
      kind: "ready",
      confirmLabel: dates.length === 1 ? "Create meeting" : `Create ${dates.length} meetings`,
      summary,
      steps: [
        {
          command: "create_meeting",
          summary,
          args: { title, dates, time, location, meetingType: type },
        },
      ],
    };
  }

  // Both remaining commands hang off exactly one existing meeting. A sentence
  // that named several ("add this to the December and January meetings") has no
  // single answer, and quietly using the first is the same silent-truncation
  // failure the multi-date create exists to avoid — so say so instead.
  if (!prior.meetingId && parsed.extraDates && parsed.extraDates.length > 0) {
    return {
      kind: "unknown",
      message:
        "I can only add to one meeting at a time. Ask me once per meeting, or say which one you meant.",
    };
  }

  const baseArgs: ResolvedArgs = { ...(prior.meetingId ? { meetingId: prior.meetingId } : {}) };
  const meetingResult = resolveMeeting(parsed, ctx, baseArgs);
  if (!meetingResult.ok) {
    return { ...meetingResult.proposal, command: parsed.command };
  }
  const meeting = meetingResult.meeting;
  const withMeeting: ResolvedArgs = { ...baseArgs, meetingId: meeting.id };

  if (parsed.command === "add_section") {
    const title = normaliseTitle(prior.title) ?? normaliseTitle(parsed.title) ?? normaliseTitle(parsed.sectionName);
    if (!title) {
      return {
        kind: "needs_input",
        command: "add_section",
        field: "title",
        question: "What should the section be called?",
        args: withMeeting,
      };
    }
    const sectionSummary = `Add a section called **${title}** to **${meeting.title}** (${formatShortDate(meeting.date)}).`;
    return {
      kind: "ready",
      confirmLabel: "Add section",
      summary: sectionSummary,
      steps: [
        { command: "add_section", summary: sectionSummary, args: { ...withMeeting, title } },
      ],
    };
  }

  // add_item
  const title = normaliseTitle(prior.title) ?? normaliseTitle(parsed.title);
  if (!title) {
    return {
      kind: "needs_input",
      command: "add_item",
      field: "title",
      question: "What should the item be called?",
      args: withMeeting,
    };
  }
  const argsWithTitle: ResolvedArgs = { ...withMeeting, title };

  // Sections this caller could actually put an item in. A private section is
  // visible to everyone but writable only by those who can view private
  // content, so offering it to a STAFF user would produce a confirm button
  // that fails on click.
  const allSections = ctx.sectionsByMeeting.get(meeting.id) ?? [];
  const sections =
    ctx.canUsePrivateSections === false ? allSections.filter((s) => !s.isPrivate) : allSections;
  if (sections.length === 0) {
    return {
      kind: "needs_input",
      command: "add_item",
      field: "sectionId",
      question: `**${meeting.title}** doesn't have any sections I can add to yet. Add a section first.`,
      args: argsWithTitle,
    };
  }

  if (prior.sectionId) {
    const found = sections.find((s) => s.id === prior.sectionId);
    if (found) {
      return readyItem(title, found, meeting, argsWithTitle);
    }
  }

  const named = normaliseTitle(parsed.sectionName);
  const matches = named ? matchSections(sections, named) : [];
  if (matches.length === 1) {
    return readyItem(title, matches[0], meeting, argsWithTitle);
  }

  return {
    kind: "choose",
    command: "add_item",
    field: "sectionId",
    question:
      matches.length > 1
        ? `More than one section matches "${named}". Which one?`
        : named
          ? `I couldn't find a section called "${named}". Which section should it go under?`
          : "Which section should it go under?",
    options: sectionOptions(matches.length > 1 ? matches : sections),
    args: argsWithTitle,
  };
}

function readyItem(
  title: string,
  section: SectionCandidate,
  meeting: MeetingCandidate,
  args: ResolvedArgs
): CommandProposal {
  const summary = `Add **${title}** under **${section.title}** on **${meeting.title}** (${formatShortDate(meeting.date)}).`;
  return {
    kind: "ready",
    confirmLabel: "Add item",
    summary,
    steps: [{ command: "add_item", summary, args: { ...args, sectionId: section.id } }],
  };
}

/** Fallback meeting title when the sentence didn't name one. Matches how
 *  districts label these in practice. */
export function defaultMeetingTitle(type: MeetingType): string {
  switch (type) {
    case "SPECIAL":
      return "Special Board Meeting";
    case "COMMITTEE":
      return "Committee Meeting";
    case "COMMITTEE_OF_THE_WHOLE":
      return "Committee of the Whole";
    case "NOTICE_OF_QUORUM":
      return "Notice of Quorum";
    default:
      return "Regular Board Meeting";
  }
}
