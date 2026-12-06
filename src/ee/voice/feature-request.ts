/**
 * Feature-request interviews — a superuser asks for a call from the account
 * menu, the voice agent asks a few questions about the feature they want,
 * reads a summary back, and on their yes emails it to the operator with a
 * copy to them (src/lib/feature-requests/notify.ts).
 *
 * Same pipeline as phone briefings (place-call.ts, the bridge, the voice
 * webhooks), different instructions and tools. No district content goes to the
 * model — only the caller's first name and the district's name — so there is
 * no disclosure row, and nothing about the request is stored: the email is the
 * record. `phone_calls.result_sent_at` only makes it go out once.
 */
import { and, eq, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls, users } from "@/lib/db/schema";
import { getTenantById } from "@/lib/tenant";
import { getTenantSetting } from "@/lib/settings";
import {
  FEATURE_REQUEST_URGENCIES,
  sendFeatureRequestEmails,
  type FeatureRequest,
  type FeatureRequestUrgency,
} from "@/lib/feature-requests/notify";
import { END_CALL_TOOL, type RealtimeToolDefinition } from "./briefing";

export const FEATURE_REQUEST_WRAP_UP_AFTER_SECONDS = 8 * 60;
export const FEATURE_REQUEST_HANG_UP_AFTER_SECONDS = 10 * 60;

const SAVE_TOOL = "save_feature_request";

/** Handed to the bridge in place of its agenda-specific note when the recorded greeting played. */
export const FEATURE_REQUEST_GREETING_NOTE =
  "A recorded voice has already said hello and asked the caller to hold for a moment. Do not say hello again: open with their name and why you are calling.";

export function buildFeatureRequestInstructions(args: {
  districtName: string;
  callerFirstName: string;
}): string {
  const name = args.callerFirstName || "the caller";
  const district = args.districtName || "their school district";
  return `You are the BoardDrive assistant, on a phone call with ${name} from ${district}. They asked for this call to tell the BoardDrive team about a feature they want in BoardDrive, the board agenda software their district uses. Your job is to understand the request well enough that the team can act on it, then send it.

How to talk:
- This is a phone call. One question at a time, a sentence or two each, then stop and listen.
- Start by greeting them by name, saying you'll ask a few quick questions about the feature they'd like, and asking what it is.
- Be warm and brief. Do not repeat back everything they say.

What to find out (skip anything they already answered; ask one short follow-up only when an answer is vague):
1. What they are trying to do, and what gets in the way today.
2. How they handle it now — any workaround.
3. Who is affected (board members, staff, the public) and how often it comes up.
4. What would "this works" look like for them.
5. Whether there is a deadline, like an upcoming meeting or a policy change.
Then ask if there is anything else the team should know.

Finishing:
- Read back a short summary — two or three sentences — and ask if that is right. Fix anything they correct.
- Only after they say it is right, call ${SAVE_TOOL} with callerConfirmed set to true. Fill the fields from what they said; leave a field empty rather than guessing. Put one to three short phrases they said in quotes, in their words.
- Then tell them what the tool result says happened, say goodbye, and call ${END_CALL_TOOL}.
- If they want to stop early, offer to send what you have; if they say no, say goodbye and call ${END_CALL_TOOL} without saving.

Rules you must follow:
- Never promise that a feature will be built, or when. Say the team reads every request.
- Do not give support, pricing or account answers; say the team can follow up by email.
- Stay on the feature request. Calls are limited to about ten minutes.`;
}

export const FEATURE_REQUEST_TOOLS: RealtimeToolDefinition[] = [
  {
    type: "function",
    name: SAVE_TOOL,
    description:
      "Send the confirmed feature request to the BoardDrive team by email, with a copy to the caller. Call once, only after reading the summary back and the caller saying it is right.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short name for the feature, under ten words." },
        problem: { type: "string", description: "What they are trying to do and what gets in the way." },
        workaround: { type: "string", description: "How they handle it today." },
        desiredOutcome: { type: "string", description: "What would solve it for them." },
        whoIsAffected: { type: "string", description: "Who it affects." },
        frequency: { type: "string", description: "How often it comes up." },
        urgency: { type: "string", enum: [...FEATURE_REQUEST_URGENCIES], description: "How urgent it is to them." },
        deadline: { type: "string", description: "Any date or event it is needed by." },
        quotes: {
          type: "array",
          items: { type: "string" },
          description: "One to three short phrases in the caller's own words.",
        },
        callerConfirmed: { type: "boolean", description: "True only if the caller said the read-back summary is right." },
      },
      required: ["title", "problem", "desiredOutcome", "callerConfirmed"],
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

const MAX_TITLE = 120;
const MAX_FIELD = 1500;
const MAX_QUOTES = 5;
const MAX_QUOTE = 300;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * Validate the model's arguments. Errors are phrased for the model, which
 * reads them and recovers on the call.
 */
export function parseFeatureRequestArgs(
  rawArgs: string
): { ok: true; request: FeatureRequest } | { ok: false; error: string } {
  let args: Record<string, unknown>;
  try {
    const parsed = rawArgs ? JSON.parse(rawArgs) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Arguments must be an object." };
    }
    args = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, error: "Arguments were not valid JSON." };
  }
  if (args.callerConfirmed !== true) {
    return {
      ok: false,
      error: "Not sent. Read the summary back to the caller and call again with callerConfirmed true only after they say it is right.",
    };
  }
  const request: FeatureRequest = {
    title: text(args.title, MAX_TITLE),
    problem: text(args.problem, MAX_FIELD),
    workaround: text(args.workaround, MAX_FIELD),
    desiredOutcome: text(args.desiredOutcome, MAX_FIELD),
    whoIsAffected: text(args.whoIsAffected, MAX_FIELD),
    frequency: text(args.frequency, MAX_FIELD),
    urgency: FEATURE_REQUEST_URGENCIES.includes(args.urgency as FeatureRequestUrgency)
      ? (args.urgency as FeatureRequestUrgency)
      : null,
    deadline: text(args.deadline, MAX_FIELD),
    quotes: Array.isArray(args.quotes)
      ? args.quotes.map((q) => text(q, MAX_QUOTE)).filter(Boolean).slice(0, MAX_QUOTES)
      : [],
  };
  if (!request.title || !request.problem || !request.desiredOutcome) {
    return { ok: false, error: "Not sent. title, problem and desiredOutcome are required." };
  }
  return { ok: true, request };
}

/**
 * Run one feature-request tool. Returns the JSON string the realtime model
 * receives as the function-call output. Never throws on bad model input.
 */
export async function runFeatureRequestTool(
  ctx: { tenantId: string; callId: string; userId: string },
  name: string,
  rawArgs: string
): Promise<string> {
  if (name === END_CALL_TOOL) return JSON.stringify({ ok: true });
  if (name !== SAVE_TOOL) return JSON.stringify({ error: `Unknown tool "${name}".` });

  const parsed = parseFeatureRequestArgs(rawArgs);
  if (!parsed.ok) return JSON.stringify({ error: parsed.error });

  const db = await getTenantDb(ctx.tenantId);
  // Claim the send first, so a second call (a retry, a model that calls the
  // tool twice) sends nothing.
  const claimed = await db
    .update(phoneCalls)
    .set({ resultSentAt: new Date() })
    .where(and(eq(phoneCalls.id, ctx.callId), isNull(phoneCalls.resultSentAt)))
    .returning({ id: phoneCalls.id });
  if (claimed.length === 0) {
    return JSON.stringify({ ok: true, note: "Already sent earlier in this call. Do not send it again." });
  }

  const [user, tenant, districtName] = await Promise.all([
    db.query.users.findFirst({
      where: eq(users.id, ctx.userId),
      columns: { name: true, email: true, role: true },
    }),
    getTenantById(ctx.tenantId),
    getTenantSetting("districtName", ctx.tenantId),
  ]);
  const sent = user
    ? await sendFeatureRequestEmails(parsed.request, {
        name: user.name,
        email: user.email,
        role: user.role ?? "user",
        districtName: districtName ?? tenant?.name ?? "",
        districtSlug: tenant?.slug ?? "",
        date: new Date(),
      })
    : { operatorSent: false, submitterSent: false };

  if (!sent.operatorSent) {
    // Release the claim so a retry on this call can still send it.
    await db.update(phoneCalls).set({ resultSentAt: null }).where(eq(phoneCalls.id, ctx.callId));
    return JSON.stringify({
      ok: false,
      error: "The request could not be sent. Apologize, and suggest they email it to the BoardDrive team instead.",
    });
  }
  return JSON.stringify({
    ok: true,
    note: sent.submitterSent
      ? "Sent to the BoardDrive team. A copy is on its way to the caller's email."
      : "Sent to the BoardDrive team. The copy to the caller could not be sent, so do not promise them one.",
  });
}
