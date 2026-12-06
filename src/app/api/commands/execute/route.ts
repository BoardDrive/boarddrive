/**
 * POST /api/commands/execute — perform a command the user has confirmed.
 *
 * Treats its payload as untrusted input, exactly like any other write route:
 * the ids are re-read from the database, the role is re-checked, the freeze and
 * plan limits are re-applied. Nothing is carried over from the interpret step —
 * not the proposal, not a token, not a signature — because nothing needs to be.
 * The checks are cheap and re-running them is what makes an AI-suggested write
 * exactly as safe as a hand-typed one.
 *
 * No AI call happens here, so there is no quota to charge and no capability to
 * pay for beyond the panel's own. The capability gate is still applied: a
 * district that switched the panel off should not have a stale tab writing
 * through it.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { executePlan } from "@/lib/commands/execute";
import { MAX_PLAN_STEPS } from "@/lib/commands/resolve";
import { isCommandId, type PlanStep, type ResolvedArgs } from "@/lib/commands/types";
import type { Role } from "@/lib/types";


/** Copy only the fields an executor reads, with a type and a length on each.
 *  Anything else in the body is discarded rather than forwarded. */
function parseArgs(raw: unknown): ResolvedArgs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown, max: number): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : undefined;

  const out: ResolvedArgs = {};
  // Bounded and type-checked like every other field. The executor re-validates
  // each entry as a real calendar date and re-applies the batch cap.
  if (Array.isArray(obj.dates)) {
    const dates = obj.dates
      .filter((d): d is string => typeof d === "string")
      .map((d) => d.trim().slice(0, 10))
      .filter((d) => d.length > 0)
      .slice(0, 32);
    if (dates.length > 0) out.dates = dates;
  }
  const meetingId = str(obj.meetingId, 64);
  const sectionId = str(obj.sectionId, 64);
  const title = str(obj.title, 500);
  const date = str(obj.date, 10);
  const time = str(obj.time, 20);
  const location = str(obj.location, 500);
  const meetingType = str(obj.meetingType, 32);
  // A plan-internal reference, not an id. The executor only honours it by
  // substituting an id a step it ran actually produced, so a forged index
  // reaches nothing.
  if (typeof obj.meetingFromStep === "number" && Number.isInteger(obj.meetingFromStep)) {
    out.meetingFromStep = obj.meetingFromStep;
  }
  if (meetingId) out.meetingId = meetingId;
  if (sectionId) out.sectionId = sectionId;
  if (title) out.title = title;
  if (date) out.date = date;
  if (time) out.time = time;
  if (location) out.location = location;
  // Validated against MEETING_TYPES by the executor, which falls back to
  // REGULAR rather than trusting this string.
  if (meetingType) out.meetingType = meetingType as ResolvedArgs["meetingType"];
  return out;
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

  // A plan, even for one action — the panel always sends `steps`. A body
  // carrying a bare command is still read, so an open tab from before this
  // shipped does not break mid-conversation.
  const rawSteps = Array.isArray(body.steps)
    ? body.steps
    : body.command !== undefined
      ? [{ command: body.command, args: body.args }]
      : [];

  const steps: PlanStep[] = [];
  for (const raw of rawSteps.slice(0, MAX_PLAN_STEPS)) {
    if (!raw || typeof raw !== "object") continue;
    const step = raw as Record<string, unknown>;
    if (!isCommandId(step.command)) {
      return NextResponse.json({ error: "Unknown command" }, { status: 400 });
    }
    steps.push({
      command: step.command,
      // Display only; the executor re-derives what it writes from `args`.
      summary: typeof step.summary === "string" ? step.summary.slice(0, 400) : "",
      args: parseArgs(step.args),
    });
  }

  if (steps.length === 0) {
    return NextResponse.json({ error: "Unknown command" }, { status: 400 });
  }

  const outcome = await executePlan(steps, { id: result.user.id, role: result.user.role as Role });

  if (!outcome.ok) {
    console.error(
      `[/api/commands/execute] ${steps.map((s) => s.command).join("+")} refused ` +
        `(${outcome.status}): ${outcome.message}`
    );
    return NextResponse.json({ error: outcome.message }, { status: outcome.status });
  }

  return NextResponse.json({ result: outcome.result }, { status: 201 });
}
