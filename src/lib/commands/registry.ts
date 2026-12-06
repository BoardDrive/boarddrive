/**
 * The closed set of commands the panel can run, and who may run them.
 *
 * This is the feature's security surface in one readable table. The
 * interpreter is told about exactly these verbs and can name no others; the
 * resolver refuses an id that is not a key here; the executor looks the role
 * requirement back up from here before it writes. A sentence that maps to
 * nothing in this file cannot reach the database, whatever the model returns.
 *
 * `roles` is a *pre-filter*, not the authorisation. It keeps the panel from
 * offering a STAFF user something they would only be 403'd on, and keeps that
 * command out of their prompt so the model does not propose it. The real check
 * is the same helper the equivalent button runs, re-applied in `execute.ts`
 * against the actual row — see the notes on each entry.
 *
 * Client-safe: plain data, imported by the panel to render its examples.
 */
import type { Role } from "@/lib/types";
import type { CommandId } from "./types";

export interface CommandSpec {
  id: CommandId;
  /** Shown in the panel's "what can I ask for" list. */
  label: string;
  /**
   * Roles allowed to *propose* this command. Mirrors the guard the executor
   * re-applies, so the two are read together — a change to one is a visible
   * lie next to the other.
   */
  roles: readonly Role[];
  /** One example sentence, shown as a clickable starter in an empty panel. */
  example: string;
  /**
   * Whole sentences a district might type to mean this verb — the same intent
   * in several vocabularies, not restatements of the label.
   *
   * Directly borrowed from `phrasings` on HelpTopic, for the same reason: the
   * words people reach for are not the words the schema uses. Nobody types
   * "add an agenda item"; they type "put custodial agreements on next week's
   * agenda" or "the board needs to vote on the budget". Without these the
   * model has only a terse hint to match against, and a sentence that names no
   * schema word reads as `unknown` — the panel's version of "that isn't
   * covered".
   *
   * Spend them on what `label` and `hint` do not already cover: the user's own
   * noun for the thing, the outcome rather than the operation, and the
   * shorthand ("pencil in", "stick a new item in").
   */
  phrasings: readonly string[];
  /**
   * Told to the model, verbatim, as the description of this verb. Written for
   * a reader that has no other context: it has to convey when the verb applies
   * and what has to be in the sentence for it to be usable.
   */
  hint: string;
}

export const COMMANDS: readonly CommandSpec[] = [
  {
    id: "create_meeting",
    label: "Create a meeting",
    // Mirrors canCreateMeeting (= isTopAdmin) and the requireRole("SUPERUSER")
    // on POST /api/meetings, which PLATFORM_ADMIN also clears.
    roles: ["PLATFORM_ADMIN", "SUPERUSER"],
    example: "Create a regular board meeting next Tuesday",
    phrasings: [
      "I need to set up next month's board meeting",
      "pencil in a special meeting for the 14th",
      "put a committee of the whole on the calendar",
      "start a new agenda for September 8",
    ],
    hint:
      "Schedule a new meeting on a given date. Needs a date. Title, meeting " +
      "type, time and location are optional — the district's defaults fill in " +
      "anything the sentence leaves out.",
  },
  {
    id: "add_section",
    label: "Add a section to an agenda",
    // POST /api/meetings/[id]/sections is requireRole("SUPERUSER").
    roles: ["PLATFORM_ADMIN", "SUPERUSER"],
    example: "Add a Personnel section to next week's meeting",
    phrasings: [
      "we need a closed session part on Tuesday's meeting",
      "put a Finance heading on the September agenda",
      "the next meeting needs a Personnel section",
      "create a new heading on next week's agenda",
    ],
    hint:
      "Add a new top-level section to an existing meeting's agenda. Needs the " +
      "section name and which meeting.",
  },
  {
    id: "add_item",
    label: "Add an agenda item",
    // POST .../items is requireAuth + canCreateItem, which admits STAFF for
    // public sections. The private-section half of that rule is not a role
    // question, so it stays in the executor where the section row is in hand.
    roles: ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"],
    example: "Add an item to Discussion next week called custodial agreements",
    phrasings: [
      "put custodial agreements on next week's agenda",
      "we need to talk about the bus contract on Tuesday",
      "the board needs to vote on the budget next meeting",
      "stick a new item in the consent agenda",
    ],
    hint:
      "Add an agenda item under a section of an existing meeting. Needs the " +
      "item title, which section, and which meeting.",
  },
];

const BY_ID = new Map<CommandId, CommandSpec>(COMMANDS.map((c) => [c.id, c]));

export function commandSpec(id: CommandId): CommandSpec | null {
  return BY_ID.get(id) ?? null;
}

/**
 * Commands this role may propose.
 *
 * Fails closed on an unknown or absent role: `roles` is an allow-list, so a
 * value that appears in none of them — READER, PUBLIC, anything added to the
 * enum later — comes back empty rather than defaulting to everything.
 */
export function commandsForRole(role: Role | null | undefined): CommandSpec[] {
  if (!role) return [];
  return COMMANDS.filter((c) => c.roles.includes(role));
}

export function roleMayPropose(role: Role | null | undefined, id: CommandId): boolean {
  if (!role) return false;
  return commandSpec(id)?.roles.includes(role) ?? false;
}
