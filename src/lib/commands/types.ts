/**
 * Shared vocabulary for the "Do It For Me" command panel.
 *
 * Client-safe: no database, no `next/server`, no AI. The panel imports these
 * types, the interpreter produces a `ParsedCommand`, and the resolver turns
 * one into a `CommandProposal`. Keeping the three in one module is what stops
 * the wire format drifting between the box the user types into and the route
 * that eventually writes a row.
 *
 * The shape here encodes the feature's central decision: **the model fills in
 * a form, it does not act.** It returns a command name from a closed set plus
 * flat, human-scale values — a title, a date, a section *name*. It never
 * returns an id, never names an endpoint, and never says whether the caller is
 * allowed. Ids are looked up server-side against what the caller can already
 * see (`resolve.ts`), and permission is decided by the same guards the
 * equivalent button runs (`execute.ts`).
 */
import type { MeetingType } from "@/lib/types";

/** The closed set of things the panel can do. Adding a verb means adding an
 *  entry to COMMANDS, a resolver branch, and an executor — never just a
 *  prompt line. */
export const COMMAND_IDS = ["create_meeting", "add_section", "add_item"] as const;
export type CommandId = (typeof COMMAND_IDS)[number];

export function isCommandId(value: unknown): value is CommandId {
  return typeof value === "string" && (COMMAND_IDS as readonly string[]).includes(value);
}

/**
 * How precisely the sentence named a date.
 *
 * Carried separately from `meetingDate` because the same ISO string means
 * different things: "next Tuesday" names one day, "next week" and "the October
 * meeting" name a span the date merely sits inside. Without this the resolver
 * has to guess by cascading windows, and a month reference like "the October
 * meeting" silently matches a meeting in late September whose week happens to
 * overlap October 1st.
 */
export type DateGranularity = "day" | "week" | "month";

export function isDateGranularity(value: unknown): value is DateGranularity {
  return value === "day" || value === "week" || value === "month";
}

/**
 * What the interpreter is allowed to return.
 *
 * Deliberately flat and deliberately id-free. `meetingDate` is the model's
 * reading of "next Tuesday" as a calendar date; `sectionName` is the words the
 * user used ("discussion"), not a match. Both are treated as guesses that the
 * resolver checks against real rows, and the confirmation step shows the
 * reader what they resolved to before anything is written.
 */
export interface ParsedCommand {
  command: CommandId | "unknown";
  /** Title of the meeting / section / item being created. */
  title?: string | null;
  /** YYYY-MM-DD. The meeting to act on, or the date to create one for. */
  meetingDate?: string | null;
  /** Whether `meetingDate` names a day, a week, or a month. */
  meetingDateGranularity?: DateGranularity | null;
  /**
   * Further dates the sentence named, beyond `meetingDate`.
   *
   * Districts approve a year of meetings in one breath — "create a meeting on
   * December 25, January 10 and March 14" — and a schema with one date field
   * answered that by silently keeping the first. The confirmation card then
   * showed a true statement about December in a way that implied the whole
   * request had been understood, which is worse than an error: the reader has
   * no way to notice the other two are gone.
   *
   * Empty or absent means the sentence named one date, or none.
   */
  extraDates?: string[] | null;
  /**
   * A second thing the sentence asked for that this command does not cover.
   *
   * "Create a meeting on December 5 and add a section called action" is two
   * actions, and the schema holds one. Without somewhere to put the remainder
   * the model has to drop it, and the confirmation card then offers the first
   * half as though it were the whole request — the same laundering that made
   * the multi-date truncation dangerous, one level up.
   *
   * Plain words, shown back to the reader. The panel does not try to run it.
   */
  extraRequest?: string | null;
  /** The section the user named, unmatched — e.g. "discussion". */
  sectionName?: string | null;
  meetingType?: MeetingType | null;
  /** 24-hour HH:MM. Normalised by the parser; rendered in 12-hour form. */
  time?: string | null;
  location?: string | null;
  /**
   * One short sentence to show the reader. Carries the "I didn't understand"
   * explanation for `unknown`, and otherwise a plain restatement of what was
   * heard. Never markup — the panel renders it as text.
   */
  reply?: string | null;
}

/**
 * What one reading cost, for the line under the answer.
 *
 * Present only when a model actually ran. Answering a "which one?" re-uses the
 * previous reading and calls nothing, so those turns carry no meta and the
 * panel shows no line — which is the truth, and also the only way the reader
 * can tell a free turn from a paid one.
 */
export interface CommandRunMeta {
  /** Gateway model id, e.g. "anthropic/claude-haiku-4.5". */
  model: string;
  /** Wall time of the model call, start to parsed answer. */
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Estimated list price in USD, or null when the model isn't priced here.
   *  See `@/lib/ai-pricing` — a missing figure is deliberate. */
  costUsd?: number | null;
}

/** A concrete, already-resolved argument set. This is what crosses the wire to
 *  /api/commands/execute, and what that route re-validates from scratch. */
export interface ResolvedArgs {
  meetingId?: string;
  sectionId?: string;
  title?: string;
  meetingType?: MeetingType;
  /** Single date — the slot a "what date?" answer fills. */
  date?: string;
  /** Every date to create, ascending and deduplicated. `create_meeting` reads
   *  this; `date` remains the one-date slot the clarifying question fills. */
  dates?: string[];
  time?: string;
  location?: string;
  /**
   * Take the meeting from an earlier step of the same plan, by index.
   *
   * "Create a meeting on December 5 and add a section called action" needs the
   * id of a meeting that does not exist when the plan is confirmed. The step
   * carries the dependency instead of an id, and the executor substitutes the
   * real one once the earlier step has run — so nothing has to invent an id,
   * and a plan can be shown in full before any of it happens.
   */
  meetingFromStep?: number;
}

/** One action in a confirmed plan. A plan of one is the ordinary case. */
export interface PlanStep {
  command: CommandId;
  /** One line for the confirmation card, e.g. "Add a section called Action". */
  summary: string;
  args: ResolvedArgs;
}

/** One option in a disambiguation prompt ("which meeting?"). */
export interface ChoiceOption {
  /** Value written back into the slot named by `field`. */
  value: string;
  label: string;
  /** Second line — a date, a meeting title. Optional. */
  detail?: string;
}

/**
 * The answer to one turn. Every branch is something the panel can render
 * without deciding anything for itself.
 *
 * `ready` is the only branch that can lead to a write, and it always goes
 * through a human confirmation first — which is also what makes the model's
 * date arithmetic acceptable. `summary` is written for that moment, so it
 * spells the date out in full rather than echoing "next Tuesday" back.
 */
export type CommandProposal =
  | {
      kind: "ready";
      /**
       * Everything about to happen, in order. A list even for one action, so
       * the panel, the wire format and the executor have a single shape and a
       * second step cannot be lost on the way through.
       */
      steps: PlanStep[];
      /** Human-readable "here is what I'm about to do", covering every step. */
      summary: string;
      /** Label for the confirm button, e.g. "Create meeting" / "Do both". */
      confirmLabel: string;
      /** Something the sentence asked for that no step will do — shown beside
       *  the plan so the reader sees what is NOT happening. */
      note?: string;
    }
  | {
      kind: "needs_input";
      command: CommandId;
      /** Which slot is missing, so the answer can be merged in. */
      field: keyof ResolvedArgs;
      question: string;
      /** Partial args gathered so far, carried into the next turn. */
      args: ResolvedArgs;
      /**
       * The rest of the reading, in the user's own words — "I've got the rest:
       * add an item called **Custodial agreements** to **Discussion**."
       *
       * Shown beneath the question so answering it visibly does not throw the
       * sentence away. This panel has already shipped one bug of exactly that
       * shape (the answer was re-interpreted as a bare option label and the
       * command was lost), and a question that shows nothing of what it is
       * holding gives the reader no way to tell the difference.
       */
      held?: string;
      /** Something the sentence asked for that this command will not do —
       *  shown beside the action so the reader sees what is NOT happening. */
      note?: string;
    }
  | {
      kind: "choose";
      command: CommandId;
      field: keyof ResolvedArgs;
      question: string;
      options: ChoiceOption[];
      args: ResolvedArgs;
      /** The rest of the reading, held while this question is answered. See
       *  the same field on `needs_input`. */
      held?: string;
      /** Something the sentence asked for that this command will not do —
       *  shown beside the action so the reader sees what is NOT happening. */
      note?: string;
    }
  | {
      kind: "denied";
      /** Why not — a role, a plan, or a published-agenda freeze. */
      message: string;
    }
  | {
      kind: "unknown";
      message: string;
      /**
       * A Help topic that matched the sentence well enough to offer its own
       * "Show me" / "Watch video" instead of a dead end. Set by the route
       * (`/api/commands/interpret`), never by this module — the lookup is
       * async (Help's platform-admin overrides live in the control DB) and
       * this module stays pure and synchronous, same as every other
       * `CommandProposal` it builds.
       */
      helpTopic?: {
        id: string;
        title: string;
        /** `HelpTopic.tour.target` — a `data-tour` value to ring, when the
         *  topic has one and it (or `tourOpenTrigger`) exists in the current
         *  page's DOM. Mirrors `help-panel.tsx`'s `hasAnchor`/`showMe`. */
        tourTarget?: string;
        /** `HelpTopic.tour.openTrigger` — a control to click open first, for
         *  a target that only exists inside a menu once opened (e.g. one
         *  status option in the Tools menu). */
        tourOpenTrigger?: string;
        hasVideo: boolean;
      };
    };

/** What became of one step of a plan. Reported per step rather than as a
 *  single verdict: a plan can succeed partway, and "created the meeting but
 *  could not add the section" is the only honest thing to say when it does. */
export interface StepResult {
  summary: string;
  ok: boolean;
  /** Why it failed, in the panel's words. Absent when `ok`. */
  error?: string;
}

/** Shape returned by POST /api/commands/execute on success. */
export interface CommandResult {
  /** One entry per step, in order. */
  steps?: StepResult[];
  /** Past-tense confirmation, e.g. 'Created "Regular Board Meeting".' */
  message: string;
  /** Where the thing that was just made lives, for an "Open it" link. */
  href?: string;
  /** Label for that link. */
  hrefLabel?: string;
}
