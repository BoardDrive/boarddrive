/**
 * Placing a phone briefing, shared by every way of asking for one: the
 * "Call me" dialog (`/api/meetings/[id]/phone-briefing`) and the MCP
 * connector's `call_me_about_meeting` tool (src/lib/mcp/tools.ts).
 *
 * One function so the two cannot drift apart on who may be called, about
 * which meeting, how often, or when. Every input is explicit — the MCP path
 * runs from a webhook with no signed tenant headers — and every refusal is a
 * value carrying the status and message the dialog has always shown.
 *
 * What it does NOT decide is the number. The dialog passes the number the
 * person typed (and remembers it); the MCP tool passes only the number already
 * on file, never one the assistant supplies.
 */
import { scrubNumbers } from "@/lib/log-safe";
import { and, eq, gte, sql } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, phoneCalls, users } from "@/lib/db/schema";
import { featureEnabled } from "@/lib/features-server";
import { featureEnabledForUser } from "@/lib/feature-allowlist";
import { getPlatformSetting, getTenantSetting } from "@/lib/settings";
import { consumeAiQuota } from "@/lib/ai-quota";
import { canCallAboutMeeting, canCallAboutMeetingStatus } from "@/lib/permissions";
import { REVIEW_PREVIEW_SETTING_KEY, parseReviewPreviewAudience } from "@/lib/review-preview";
import type { Plan } from "@/lib/tenant";
import type { Role } from "@/lib/types";
import { signCallToken } from "./call-token";
import type { PhoneCallKind } from "./call-kinds";
import { placeTwilioCall, TERMINAL_CALL_STATUSES } from "./twilio";
import { bridgeHasCapacity, getBridgeConfig, getTwilioConfig } from "./server";

/**
 * How long an unfinished call blocks a second one. Two windows, because the two
 * states mean different things: a CONNECTED call really is on the line for up
 * to 20 minutes, while one still dialing has either rung out within a minute or
 * lost its callbacks — and a lost callback (a row stuck at "queued") used to
 * lock the person out for half an hour after their phone went to voicemail.
 */
const CONNECTED_CALL_WINDOW_MS = 25 * 60 * 1000;
const DIALING_CALL_WINDOW_MS = 2 * 60 * 1000;
/** Backstop on dial attempts, connected or not. There is no separate cap on connected calls. */
const ATTEMPTS_PER_USER_PER_DAY = 15;
/**
 * Feature-request interviews on top of that: one person asking for several
 * features is fine, an afternoon of paid interview minutes is not.
 */
const FEATURE_REQUEST_ATTEMPTS_PER_USER_PER_DAY = 3;

type BriefingRefusal = {
  ok: false;
  status: number;
  error: string;
  headers?: Record<string, string>;
};

interface BriefingCaller {
  tenantId: string;
  plan: Plan;
  user: { id: string; email: string; role: Role };
}

/**
 * May this person be phoned about this meeting? The capability, the Settings
 * allowlist (enforced here, not only in the UI, because each call is paid
 * audio), the meeting's status as they could open it in the app, and the
 * per-meeting board switch and one-week window.
 */
export async function checkBriefingAccess(
  caller: BriefingCaller,
  meetingId: string
): Promise<{ ok: true } | BriefingRefusal> {
  const { tenantId, plan, user } = caller;
  if (!(await featureEnabled("aiPhoneBriefingEnabled", { tenantId, plan }))) {
    return { ok: false, status: 403, error: "AI phone briefings are turned off for this district." };
  }
  const allowlist = await getTenantSetting("aiPhoneBriefingEmails", tenantId);
  if (!featureEnabledForUser(true, allowlist, user.email)) {
    return { ok: false, status: 403, error: "Phone briefings are not turned on for your account." };
  }

  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, status: true, date: true, phoneBriefingVisibleToBoard: true },
  });
  // A caller who may not see the meeting gets the same 404 as one that doesn't exist.
  const audience = parseReviewPreviewAudience(
    await getTenantSetting(REVIEW_PREVIEW_SETTING_KEY, tenantId).catch(() => null)
  );
  if (!meeting || !canCallAboutMeetingStatus(user.role, meeting.status, audience)) {
    return { ok: false, status: 404, error: "Phone briefings are not available for this meeting yet." };
  }
  if (!canCallAboutMeeting(user.role, meeting.phoneBriefingVisibleToBoard, meeting.date)) {
    return { ok: false, status: 403, error: "The review call is not available for this meeting." };
  }
  return { ok: true };
}

/** The platform switch for feature-request calls (/platform/settings/pro). */
async function featureRequestCallsEnabled(): Promise<boolean> {
  return (await getPlatformSetting("featureRequestCallsEnabled")) === "true";
}

/**
 * May this person ask for a feature-request call? Superusers on any plan,
 * while the platform switch is on. Not a registry capability: it is feedback
 * to the operator, not something a district buys. An impersonated session is
 * refused because the call would ring the real person's phone.
 */
export async function checkFeatureRequestAccess(caller: {
  user: { role: Role };
  impersonating: boolean;
}): Promise<{ ok: true } | BriefingRefusal> {
  if (!(await featureRequestCallsEnabled())) {
    return { ok: false, status: 403, error: "Feature-request calls are turned off." };
  }
  if (caller.user.role !== "SUPERUSER") {
    return { ok: false, status: 403, error: "Only superusers can request a feature by phone." };
  }
  if (caller.impersonating) {
    return { ok: false, status: 403, error: "Feature-request calls are not available while impersonating." };
  }
  return { ok: true };
}

/**
 * Place the call. The caller has already passed `checkBriefingAccess` and
 * normalized `phone`. `rememberPhone` stores the number on the user — only for
 * a number the person typed themselves, since asking for the call at that
 * number is the consent to be called there.
 */
export async function placeBriefingCall(args: {
  tenantId: string;
  userId: string;
  meetingId: string;
  phone: string;
  rememberPhone: boolean;
  /** Public origin of this app, for Twilio's webhooks. */
  origin: string;
}): Promise<{ ok: true; callId: string } | BriefingRefusal> {
  return placeCall({ ...args, kind: "briefing" });
}

/**
 * Place a feature-request interview. The caller has already passed
 * `checkFeatureRequestAccess` and normalized `phone`.
 */
export async function placeFeatureRequestCall(args: {
  tenantId: string;
  userId: string;
  phone: string;
  rememberPhone: boolean;
  origin: string;
}): Promise<{ ok: true; callId: string } | BriefingRefusal> {
  return placeCall({ ...args, kind: "feature_request", meetingId: null });
}

/**
 * Every kind of call shares the dialing, the per-person limits (a briefing
 * and an interview cannot ring the same phone at once), bridge capacity and
 * the district's AI allowance.
 */
async function placeCall(args: {
  kind: PhoneCallKind;
  tenantId: string;
  userId: string;
  meetingId: string | null;
  phone: string;
  rememberPhone: boolean;
  origin: string;
}): Promise<{ ok: true; callId: string } | BriefingRefusal> {
  const { kind, tenantId, userId, meetingId, phone } = args;
  const [twilio, bridge] = await Promise.all([getTwilioConfig(), getBridgeConfig()]);
  if (!twilio || !bridge) {
    return { ok: false, status: 503, error: "Phone calls are not set up on this platform yet." };
  }

  const db = await getTenantDb(tenantId);

  // The per-person limits are counted from this person's recent rows, so the
  // count and the insert that adds to it have to be one step: otherwise a burst
  // of concurrent requests all read the same rows, all pass, and each dials.
  // The transaction-scoped advisory lock serializes one person's requests
  // (across instances, since it lives in the database) and is released at
  // commit, before anything slow — the bridge and Twilio calls stay outside it.
  const reserved = await db.transaction(async (tx): Promise<{ ok: true; callId: string } | BriefingRefusal> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`phone_call:${userId}`}))`);
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await tx.query.phoneCalls.findMany({
      where: and(eq(phoneCalls.userId, userId), gte(phoneCalls.createdAt, since)),
      columns: { kind: true, status: true, createdAt: true, connectedAt: true },
    });
    const inFlight = recent.some((c) => {
      if (TERMINAL_CALL_STATUSES.has(c.status) || c.status === "voicemail") return false;
      const age = Date.now() - c.createdAt.getTime();
      return c.connectedAt ? age < CONNECTED_CALL_WINDOW_MS : age < DIALING_CALL_WINDOW_MS;
    });
    if (inFlight) {
      return { ok: false, status: 409, error: "A call to you is already in progress." };
    }
    if (recent.length >= ATTEMPTS_PER_USER_PER_DAY) {
      return {
        ok: false,
        status: 429,
        error: `You can request up to ${ATTEMPTS_PER_USER_PER_DAY} calls a day.`,
      };
    }
    if (
      kind === "feature_request" &&
      recent.filter((c) => c.kind === "feature_request").length >= FEATURE_REQUEST_ATTEMPTS_PER_USER_PER_DAY
    ) {
      return {
        ok: false,
        status: 429,
        error: `You can request up to ${FEATURE_REQUEST_ATTEMPTS_PER_USER_PER_DAY} feature-request calls a day. You can also email your request.`,
      };
    }

    const [row] = await tx
      .insert(phoneCalls)
      .values({ kind, meetingId, userId, toNumber: phone, status: "queued" })
      .returning({ id: phoneCalls.id });
    return { ok: true, callId: row.id };
  });
  if (!reserved.ok) return reserved;
  const call = { id: reserved.callId };

  // A refusal after the reservation takes the row back out, so a request that
  // never dialed does not count against the person's daily limit — the same
  // as before the reservation moved ahead of these checks.
  const release = () => db.delete(phoneCalls).where(eq(phoneCalls.id, call.id));

  const capacity = await bridgeHasCapacity(bridge);
  if (capacity === "full") {
    await release();
    return { ok: false, status: 503, error: "All phone lines are busy. Please try again in a few minutes." };
  }
  if (capacity === "unreachable") {
    await release();
    return { ok: false, status: 503, error: "Phone calls are unavailable right now. Please try again later." };
  }

  const quota = await consumeAiQuota(tenantId);
  if (!quota.allowed) {
    await release();
    return {
      ok: false,
      status: 429,
      error: `This district has reached its daily limit of ${quota.limit} AI requests. It resets at midnight UTC.`,
      headers: { "Retry-After": String(secondsUntilUtcMidnight()) },
    };
  }

  if (args.rememberPhone) {
    await db.update(users).set({ phone }).where(eq(users.id, userId));
  }

  const token = encodeURIComponent(signCallToken({ callId: call.id, tenantId }));
  try {
    const sid = await placeTwilioCall(twilio, {
      to: phone,
      twimlUrl: `${args.origin}/api/webhooks/voice/twiml?token=${token}`,
      statusCallbackUrl: `${args.origin}/api/webhooks/voice/status?token=${token}`,
      amdCallbackUrl: `${args.origin}/api/webhooks/voice/amd?token=${token}`,
    });
    await db.update(phoneCalls).set({ twilioCallSid: sid }).where(eq(phoneCalls.id, call.id));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Carrier errors often quote the number that was dialled.
    console.error("[voice/place-call] failed to place call:", scrubNumbers(message));
    await db
      .update(phoneCalls)
      .set({ status: "failed", errorMessage: message, endedAt: new Date() })
      .where(eq(phoneCalls.id, call.id));
    return { ok: false, status: 502, error: "Could not place the call. Please try again." };
  }
  return { ok: true, callId: call.id };
}

function secondsUntilUtcMidnight(): number {
  const now = new Date();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}
