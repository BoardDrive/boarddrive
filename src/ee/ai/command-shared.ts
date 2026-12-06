/**
 * Prompt construction and output parsing for the "Do It For Me" command panel.
 *
 * The model's entire job is one translation: an English sentence in, a filled
 * form out. It is given the verbs it may name (already filtered to the ones the
 * caller's role can run), today's date so "next Tuesday" means something, and
 * the section headings the district uses so it can tell which words in the
 * sentence name a section. It is told, in as many words, that it is not the thing doing the
 * work — the confirmation and the write happen elsewhere, behind the same
 * checks as the equivalent button.
 *
 * What it is NOT given, and must never be: agenda item text, attachment
 * contents, minutes, or anything *inside* a private section. Section titles are
 * the most it sees, and those are not private — `filterSectionsForUser` keeps a
 * closed session's title and empties its contents, because a public agenda
 * lists "Closed Session" as an item of business. So the closed-session boundary
 * in `ai-privacy.ts` is respected by construction: the contents this call would
 * have to leak are never fetched.
 */

import type { CommandRunMeta, ParsedCommand } from "@/lib/commands/types";
import { isCommandId, isDateGranularity } from "@/lib/commands/types";
import {
  isIsoDate,
  normaliseMeetingType,
  normaliseTime,
  normaliseTitle,
} from "@/lib/commands/resolve";

export interface CommandVerb {
  id: string;
  hint: string;
  /** Whole sentences that mean this verb — see `phrasings` on CommandSpec. */
  phrasings?: readonly string[];
}

export interface CommandInterpretContext {
  /** What the user typed. Capped by the route. */
  utterance: string;
  /** Verbs this caller may run, from the command registry. */
  verbs: CommandVerb[];
  /** Today, as YYYY-MM-DD in the district's reckoning. */
  today: string;
  /**
   * Section headings the caller can see — the meeting in view first, then the
   * district's other agendas. Vocabulary only: it tells the model which words
   * in the sentence are a section name, and the resolver does the matching.
   */
  sectionTitles?: string[];
  /** Dates of upcoming meetings, so "next week's meeting" can be pinned. */
  upcomingMeetingDates?: string[];
  /** Prior turns of this same command, oldest first. Short by construction. */
  history?: { role: "user" | "assistant"; content: string }[];
}

/**
 * What `interpretCommand` hands back: the reading, plus what it cost to get.
 *
 * The meta rides with the answer rather than being logged only, because the
 * panel shows it. A district deciding whether to let their office lean on this
 * should be able to see the model, the wait and the price on the card itself —
 * not have to ask us to read a server log.
 */
export interface CommandInterpretation {
  steps: ParsedCommand[];
  meta: CommandRunMeta;
}

function weekdayOf(iso: string): string {
  return new Date(iso + "T00:00:00").toLocaleDateString("en-US", { weekday: "long" });
}

/**
 * `basePrompt` is the district-editable persona (prompt key: `command_bar`).
 * Everything that constrains behaviour is appended below it rather than left
 * editable — a district adjusting tone must not be able to remove the closed
 * verb set, the JSON contract, or the "you do not act" framing.
 */
export function buildCommandMessages(
  ctx: CommandInterpretContext,
  basePrompt: string
): {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
} {
  // `phrasings` come along for the same reason the help corpus sends them: the
  // hint describes the verb in the schema's words, and the sentence in front of
  // the model is in the district's. Seeing what each verb is actually *asked
  // as* is what stops a request landing on "unknown" for want of a schema word.
  const verbList = ctx.verbs
    .map((v) => {
      const asked = v.phrasings?.length
        ? `\n  Asked as: ${v.phrasings.join(" / ")}`
        : "";
      return `- "${v.id}": ${v.hint}${asked}`;
    })
    .join("\n");

  const system = [
    basePrompt.trim(),
    ``,
    `Today is ${weekdayOf(ctx.today)}, ${ctx.today}.`,
    ``,
    `You do not perform actions. You read one sentence and fill in a form.`,
    `Someone else shows the filled form to the person who typed it, they`,
    `confirm it, and only then does anything happen. So: never claim to have`,
    `done something, and never refuse on the grounds of permission — whether`,
    `they are allowed is checked after you, against the real records.`,
    ``,
    `The ONLY commands that exist are:`,
    verbList,
    ``,
    `If the sentence is not one of those — a question, a greeting, a request`,
    `for something not listed — use one step with "command": "unknown", and put`,
    `a short, friendly sentence in the TOP-LEVEL "reply" field (beside "steps",`,
    `not inside a step) saying what you can do instead. Do not stretch a`,
    `sentence to fit a command it isn't.`,
    ``,
    `DATES. Resolve relative dates against today's date above. Return`,
    `"meetingDate" as YYYY-MM-DD, and "meetingDateGranularity" saying how`,
    `precisely the sentence named it — this is what decides how widely the`,
    `date is matched, so getting it right matters more than the date itself.`,
    `- A specific day ("next Tuesday", "the 14th", "October 5th") — that day,`,
    `  granularity "day".`,
    `- A week ("next week", "this week") — any date inside it, granularity`,
    `  "week".`,
    `- A month ("October", "the October meeting", "next month") — any date`,
    `  inside it, granularity "month".`,
    `- No date mentioned at all — leave both null. Do not guess.`,
    ``,
    `SEVERAL DATES. A sentence can name more than one ("create a meeting on`,
    `December 25, January 10 and March 14"). Put the FIRST in "meetingDate"`,
    `and every other one in "extraDates" as YYYY-MM-DD. Never drop a date you`,
    `were given — the person is shown the full list and confirms it, so a`,
    `missing one is a meeting that silently never gets scheduled.`,
    `A date with no year is the next one still to come.`,
    `If a date cannot exist ("February 30"), do not invent a nearby one: use`,
    `"command": "unknown" and say in "reply" that it isn't a real date.`,
    ``,
    `MORE THAN ONE ACTION. A sentence can ask for two things at once`,
    `("create a meeting on December 5 and add a section called action").`,
    `Return one entry in "steps" per action, in the order the sentence gives`,
    `them. A later step may depend on an earlier one — a section added to the`,
    `meeting just created — and that is fine: describe it normally and leave`,
    `its date null. The person is shown the whole list and confirms it before`,
    `anything happens.`,
    `Use "extraRequest" only for something that is NOT one of the commands`,
    `above ("and email the board about it"). Never silently drop either kind:`,
    `a request that disappears is work they think is done and isn't.`,
    ctx.upcomingMeetingDates?.length
      ? `Meetings already scheduled: ${ctx.upcomingMeetingDates.join(", ")}. ` +
        `Use these ONLY to settle a vague reference ("the next meeting"). If the ` +
        `sentence names a date or period, return what it says even when no ` +
        `meeting is scheduled then — answering "the October meeting" with a ` +
        `September date because September is on the list is worse than no match.`
      : ``,
    ``,
    `SECTIONS. Put the section the user named in "sectionName", copying THEIR`,
    `words ("discussion"), not a corrected or expanded form. It is matched`,
    `against the real agenda afterwards.`,
    ctx.sectionTitles?.length
      ? `Section headings this district uses: ${ctx.sectionTitles.join(", ")}. ` +
        `Use these to recognise WHICH PART of the sentence names a section — ` +
        `not to correct it. Still return the user's own words.`
      : ``,
    ``,
    `TITLES. "title" is the name of the thing being created — the meeting, the`,
    `section, or the agenda item. Capitalise it as a person would write it`,
    `("Custodial agreements"), but do not invent detail the sentence lacks.`,
    `Leave it null when no name was given.`,
    `For "add_section" the new heading goes in "title", not "sectionName" —`,
    `"sectionName" is only ever an EXISTING section being pointed at.`,
    ``,
    `Respond with JSON only, no code fences, no commentary. "steps" holds one`,
    `object per action, usually just one:`,
    `{"steps": [{"command": "...", "title": null, "meetingDate": null,`,
    `  "meetingDateGranularity": null, "extraDates": [], "sectionName": null,`,
    `  "meetingType": null, "time": null, "location": null}],`,
    ` "extraRequest": null, "reply": null}`,
    ``,
    `"meetingDateGranularity" is "day", "week", "month", or null.`,
    ``,
    `"meetingType" is one of REGULAR, SPECIAL, COMMITTEE,`,
    `COMMITTEE_OF_THE_WHOLE, NOTICE_OF_QUORUM, or null.`,
    `"time" is 24-hour "HH:MM", or null.`,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    system,
    messages: [...(ctx.history ?? []), { role: "user", content: ctx.utterance }],
  };
}

/** Strips ``` fences some providers add despite instructions. */
export function stripFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
}

/**
 * Parse model output into a `ParsedCommand`.
 *
 * Every field is validated against the same normalisers the resolver uses, and
 * anything unrecognised is dropped to null rather than passed along — a bad
 * time becomes "no time given" (so the district default applies), not a bad
 * time written into a row. A command name outside `validCommands` degrades to
 * "unknown", which is what makes the role pre-filter real: naming a verb the
 * caller may not run is indistinguishable from naming a verb that doesn't
 * exist.
 *
 * Returns null only when the output is not usable JSON at all, so the caller
 * can say "I didn't understand" rather than render half a form.
 */
export function parseCommandOutput(
  raw: string,
  validCommands: ReadonlySet<string>
): ParsedCommand[] | null {
  if (!raw || raw.trim().length < 2) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const envelope = parsed as Record<string, unknown>;
  // Whole-response fields, shared by every step.
  const sharedReply =
    typeof envelope.reply === "string" ? envelope.reply.trim().slice(0, 400) : null;
  const sharedExtra =
    typeof envelope.extraRequest === "string" && envelope.extraRequest.trim()
      ? envelope.extraRequest.trim().slice(0, 200)
      : null;

  // A single object rather than a list is still read — the shape is easy for a
  // model to miss, and losing the whole request over an envelope would be a
  // worse failure than the one this list exists to fix.
  const rawSteps = Array.isArray(envelope.steps)
    ? envelope.steps
    : envelope.command !== undefined
      ? [envelope]
      : [];
  if (rawSteps.length === 0) {
    return [{ command: "unknown", reply: sharedReply }];
  }

  // `reply` and `extraRequest` are documented on the envelope, but `command`
  // sits inside a step — so "set command to unknown and put a sentence in
  // reply" reads as one instruction about one object, and a model that follows
  // it literally puts both in the step. Accepting either level costs nothing;
  // the alternative is silently dropping the explanation and showing the
  // reader a generic "I didn't catch a command" instead of the real reason.
  const firstStepReply = rawSteps.find(
    (s): s is Record<string, unknown> =>
      !!s && typeof s === "object" && typeof (s as Record<string, unknown>).reply === "string"
  );
  const reply =
    sharedReply ??
    (firstStepReply ? String(firstStepReply.reply).trim().slice(0, 400) || null : null);

  const firstStepExtra = rawSteps.find(
    (s): s is Record<string, unknown> =>
      !!s &&
      typeof s === "object" &&
      typeof (s as Record<string, unknown>).extraRequest === "string"
  );
  const extra =
    sharedExtra ??
    (firstStepExtra
      ? String(firstStepExtra.extraRequest).trim().slice(0, 200) || null
      : null);

  const steps = rawSteps
    .filter((step): step is Record<string, unknown> => !!step && typeof step === "object")
    .map((step) => parseStep(step, validCommands, reply, extra));

  return steps.length > 0 ? steps : [{ command: "unknown", reply }];
}

function parseStep(
  obj: Record<string, unknown>,
  validCommands: ReadonlySet<string>,
  sharedReply: string | null,
  sharedExtra: string | null
): ParsedCommand {
  const reply = sharedReply;

  const named = obj.command;
  const command =
    isCommandId(named) && validCommands.has(named) ? named : ("unknown" as const);

  if (command === "unknown") {
    return { command: "unknown", reply, extraRequest: sharedExtra };
  }

  const meetingDate =
    typeof obj.meetingDate === "string" && isIsoDate(obj.meetingDate)
      ? obj.meetingDate
      : null;

  return {
    command,
    title: normaliseTitle(obj.title),
    meetingDate,
    // Dropped along with the date it describes: a granularity without a date
    // says nothing, and a bad one would widen the match rather than narrow it.
    meetingDateGranularity:
      meetingDate && isDateGranularity(obj.meetingDateGranularity)
        ? obj.meetingDateGranularity
        : null,
    // Kept even when `meetingDate` itself was rejected: the caller needs to
    // know several dates were named, and dropping them here is precisely the
    // silent truncation this field exists to prevent.
    extraDates: Array.isArray(obj.extraDates)
      ? obj.extraDates.filter((d): d is string => isIsoDate(d) && d !== meetingDate)
      : null,
    // Shown to the reader verbatim, so it is length-capped and never
    // interpreted as an instruction.
    extraRequest: sharedExtra,
    sectionName: normaliseTitle(obj.sectionName),
    meetingType: normaliseMeetingType(obj.meetingType),
    time: normaliseTime(obj.time),
    location: normaliseTitle(obj.location),
    reply,
  };
}

/** Max prior turns kept. A command conversation is a slot-filling exchange,
 *  not a discussion; this bounds both cost and drift. */
export const MAX_COMMAND_HISTORY = 6;
