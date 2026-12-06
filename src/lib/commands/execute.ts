/**
 * Performs a confirmed command.
 *
 * The contract with the rest of the feature: **nothing that happened earlier in
 * the conversation is trusted here.** The panel sends a command id and a set of
 * concrete ids, and this module re-derives every answer from the database as
 * though the request had arrived cold — the row exists, the caller's role
 * admits it, the agenda isn't frozen. That is what lets the
 * interpreter be a convenience rather than a privilege: a tampered payload
 * reaches exactly the same guards as a hand-written `fetch` to the equivalent
 * route, because they are the same guards.
 *
 * Each executor is deliberately a mirror of one existing POST handler rather
 * than a shared abstraction over them. The handlers are the specification; when
 * one gains a rule, the diff should be obvious next to its twin here.
 */
import { and, desc, eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, meetings, sections } from "@/lib/db/schema";
import { canCreateItem, canCreateMeeting } from "@/lib/permissions";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import { createMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { MEETING_TYPES, type MeetingType, type Role } from "@/lib/types";
import { roleMayPropose } from "./registry";
import { isIsoDate, MAX_DATES_PER_COMMAND } from "./resolve";
import type {
  CommandId,
  CommandResult,
  PlanStep,
  ResolvedArgs,
  StepResult,
} from "./types";

export type ExecuteOutcome =
  | {
      ok: true;
      result: CommandResult;
      /** Set by create_meeting so a later step in the same plan can hang off
       *  the meeting it just made. The first one, when several were created. */
      createdMeetingId?: string;
    }
  | { ok: false; status: number; message: string };

interface Actor {
  id: string;
  role: Role;
}

function fail(status: number, message: string): ExecuteOutcome {
  return { ok: false, status, message };
}

/**
 * The published-agenda freeze, in the wording the panel should say.
 *
 * `requireUnfrozenStructure` answers the same question but as a NextResponse;
 * this path needs the sentence, not the envelope. The predicate is shared, so
 * the two cannot disagree about *when* it applies.
 */
function frozenDenial(status: string): ExecuteOutcome | null {
  if (!isNoticeFrozen(status)) return null;
  return fail(
    403,
    "That agenda is published, so its sections and items are locked. " +
      "Unpublish it first if you need to change what was noticed."
  );
}

/**
 * Run a confirmed plan, in order.
 *
 * Sequential and deliberately not transactional. The steps span different
 * tables and different guards, and a partial success is still worth having —
 * the meeting exists even if the section did not get added. What is NOT
 * acceptable is being quiet about it, so every step's outcome is reported and
 * the caller renders the whole account.
 *
 * A step referring to `meetingFromStep` gets the id the earlier step actually
 * created, substituted here rather than trusted from the browser. Every step
 * still runs through the same per-command guards as a standalone request.
 */
export async function executePlan(
  steps: readonly PlanStep[],
  actor: Actor,
): Promise<ExecuteOutcome> {
  if (steps.length === 0) return fail(400, "There was nothing to do.");

  const results: StepResult[] = [];
  const createdByStep = new Map<number, string>();
  let firstHref: string | undefined;
  let firstHrefLabel: string | undefined;

  for (const [i, step] of steps.entries()) {
    let args = step.args;

    if (typeof args.meetingFromStep === "number") {
      const inherited = createdByStep.get(args.meetingFromStep);
      if (!inherited) {
        // The step it depends on did not run, or did not create anything.
        results.push({
          summary: step.summary,
          ok: false,
          error: "The meeting it needed wasn't created, so I skipped this.",
        });
        continue;
      }
      args = { ...args, meetingId: inherited };
    }

    const outcome = await executeCommand(step.command, args, actor);
    if (!outcome.ok) {
      results.push({ summary: step.summary, ok: false, error: outcome.message });
      // Keep going: later steps may not depend on this one, and stopping would
      // hide whether they would have worked.
      continue;
    }

    // The executor's own words, not the plan's. A step that has happened is
    // reported in the past tense — "Created X as a draft", not "Create X" —
    // because the same card becomes the record of what was done, and a record
    // written in the future tense reads as though it is still pending.
    results.push({ summary: outcome.result.message, ok: true });
    if (outcome.createdMeetingId) createdByStep.set(i, outcome.createdMeetingId);
    if (!firstHref && outcome.result.href) {
      firstHref = outcome.result.href;
      firstHrefLabel = outcome.result.hrefLabel;
    }
  }

  const done = results.filter((r) => r.ok).length;
  const failed = results.length - done;

  // Everything failed and nothing was written — report it as a refusal so the
  // panel shows an error rather than a success with an empty account.
  if (done === 0) {
    return fail(400, results[0]?.error ?? "None of that went through.");
  }

  return {
    ok: true,
    result: {
      steps: results,
      message:
        failed === 0
          ? results.length === 1
            ? results[0].summary
            : `Done — all ${results.length} steps.`
          : `Did ${done} of ${results.length}. The rest didn't go through.`,
      href: firstHref,
      hrefLabel: firstHrefLabel,
    },
  };
}

export async function executeCommand(
  command: CommandId,
  args: ResolvedArgs,
  actor: Actor,
): Promise<ExecuteOutcome> {
  // The registry's role table, re-applied. The panel filters its suggestions by
  // the same list, so reaching this branch means the payload did not come from
  // the panel as shipped.
  if (!roleMayPropose(actor.role, command)) {
    return fail(403, "Your role can't do that.");
  }

  switch (command) {
    case "create_meeting":
      return createMeeting(args, actor);
    case "add_section":
      return addSection(args, actor);
    case "add_item":
      return addItem(args, actor);
    default:
      return fail(400, "Unknown command.");
  }
}

/* -------------------------------------------------------- create_meeting */

/** Mirrors POST /api/meetings. */
async function createMeeting(
  args: ResolvedArgs,
  actor: Actor,
): Promise<ExecuteOutcome> {
  if (!canCreateMeeting(actor)) {
    return fail(403, "Only a superuser can create meetings.");
  }

  const title = typeof args.title === "string" ? args.title.trim() : "";
  const time = typeof args.time === "string" ? args.time.trim() : "";
  const location = typeof args.location === "string" ? args.location.trim() : "";

  if (!title || !time || !location) {
    return fail(400, "I'm missing the title, time or location for that meeting.");
  }

  // `dates` is the list the confirmation card named; `date` is the single-slot
  // fallback for a payload that predates it.
  const dates = (args.dates ?? (args.date ? [args.date] : [])).filter(isIsoDate);
  if (dates.length === 0) {
    return fail(400, "That date didn't look like a real calendar date.");
  }
  if (dates.length > MAX_DATES_PER_COMMAND) {
    return fail(400, `That's more than ${MAX_DATES_PER_COMMAND} meetings at once.`);
  }
  const type: MeetingType = (MEETING_TYPES as readonly string[]).includes(
    args.meetingType ?? ""
  )
    ? (args.meetingType as MeetingType)
    : "REGULAR";

  const db = await getTenantDb();

  const created = await db
    .insert(meetings)
    .values(
      dates.map((date) => ({ title, type, date, time, location, status: "DRAFT" as const }))
    )
    .returning();

  // Non-fatal, exactly as in the route: a district with no Drive configured
  // still gets its meetings. Folders are per-meeting, so one failure does not
  // cost the others.
  for (const meeting of created) {
    try {
      const tenantId = await getTenantId();
      const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      await createMeetingDraftFolder(cred, meeting.id, meeting.date, meeting.title);
    } catch (err) {
      console.error("[/api/commands/execute] Drive folder creation failed (non-fatal):", err);
    }
  }

  const first = created[0];
  return {
    ok: true,
    createdMeetingId: first.id,
    result: {
      message:
        created.length === 1
          ? `Created **${first.title}** as a draft.`
          : `Created **${created.length} draft meetings**.`,
      // One meeting opens its own agenda; several are easier to see on the
      // dashboard than by picking one arbitrarily.
      href: created.length === 1 ? `/meetings/${first.id}/edit` : "/dashboard",
      hrefLabel: created.length === 1 ? "Open the agenda" : "See them on the dashboard",
    },
  };
}

/* ----------------------------------------------------------- add_section */

/** Mirrors POST /api/meetings/[id]/sections. */
async function addSection(args: ResolvedArgs, actor: Actor): Promise<ExecuteOutcome> {
  if (!canCreateMeeting(actor)) {
    return fail(403, "Only a superuser can add sections.");
  }
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title) return fail(400, "I didn't catch what the section should be called.");
  if (!args.meetingId) return fail(400, "I lost track of which meeting that was for.");

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, args.meetingId),
    columns: { id: true, title: true, status: true },
  });
  if (!meeting) return fail(404, "I couldn't find that meeting any more.");

  const frozen = frozenDenial(meeting.status);
  if (frozen) return frozen;

  const [section] = await db
    .insert(sections)
    .values({
      meetingId: meeting.id,
      title,
      sortOrder: await nextSortOrder(db, "section", meeting.id),
    })
    .returning();

  return {
    ok: true,
    result: {
      message: `Added **${section.title}** to ${meeting.title}.`,
      href: `/meetings/${meeting.id}/edit`,
      hrefLabel: "Open the agenda",
    },
  };
}

/* -------------------------------------------------------------- add_item */

/** Mirrors POST /api/meetings/[id]/sections/[sectionId]/items. */
async function addItem(args: ResolvedArgs, actor: Actor): Promise<ExecuteOutcome> {
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title) return fail(400, "I didn't catch what the item should be called.");
  if (!args.meetingId || !args.sectionId) {
    return fail(400, "I lost track of which section that was for.");
  }

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, args.meetingId),
    columns: { id: true, title: true, status: true },
  });
  if (!meeting) return fail(404, "I couldn't find that meeting any more.");

  const frozen = frozenDenial(meeting.status);
  if (frozen) return frozen;

  // The section must belong to the meeting the payload claims — otherwise a
  // caller who may write to one meeting could aim an item at another's section.
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, args.sectionId), eq(sections.meetingId, meeting.id)),
    columns: { id: true, title: true, isPrivate: true },
  });
  if (!section) return fail(404, "I couldn't find that section any more.");

  // The private half of the rule, which the registry's role table can't express:
  // STAFF may create items, but not inside a private section.
  if (!canCreateItem(actor, section.isPrivate)) {
    return fail(403, "Your role can't add items to that section.");
  }

  const [item] = await db
    .insert(agendaItems)
    .values({
      sectionId: section.id,
      title,
      description: "",
      recommendedAction: "",
      sortOrder: await nextSortOrder(db, "item", section.id),
      status: "DRAFT",
      // Inherit the section's privacy, matching the route: an item added to a
      // private section must not surface on the public agenda by default.
      isPrivate: section.isPrivate,
      createdBy: actor.id,
    })
    .returning();

  return {
    ok: true,
    result: {
      message: `Added **${item.title}** under ${section.title}.`,
      href: `/meetings/${meeting.id}/items/${item.id}`,
      hrefLabel: "Open the item",
    },
  };
}

/* ---------------------------------------------------------------- shared */

/**
 * Append position for a new row.
 *
 * The editor sends an explicit `sortOrder` because it already knows the list it
 * is inserting into; the panel does not, so it reads the tail. Racing two
 * appends can duplicate an index, which the editor's own reorder tolerates —
 * the same outcome as two people clicking Add at once today.
 */
async function nextSortOrder(
  db: Awaited<ReturnType<typeof getTenantDb>>,
  kind: "section" | "item",
  parentId: string
): Promise<number> {
  if (kind === "section") {
    const last = await db.query.sections.findFirst({
      where: eq(sections.meetingId, parentId),
      orderBy: [desc(sections.sortOrder)],
      columns: { sortOrder: true },
    });
    return (last?.sortOrder ?? -1) + 1;
  }
  const last = await db.query.agendaItems.findFirst({
    where: eq(agendaItems.sectionId, parentId),
    orderBy: [desc(agendaItems.sortOrder)],
    columns: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}
