import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantContext } from "@/lib/tenant";
import { phoneCalls, users } from "@/lib/db/schema";
import { PHONE_BRIEFING_ROLES } from "@/lib/permissions";
import type { Role } from "@/lib/types";
import {
  TERMINAL_CALL_STATUSES,
  checkBriefingAccess,
  formatPhoneNumber,
  getTwilioConfig,
  hangUpTwilioCall,
  normalizePhoneNumber,
  placeBriefingCall,
  publicOrigin,
} from "@/ee";

/**
 * "Call me about this meeting" — an AI voice agent phones the signed-in board
 * member and answers questions about a published agenda. See src/ee/voice.
 *
 * Board members, superusers and admins (PHONE_BRIEFING_ROLES); STAFF is out.
 * PLATFORM_ADMIN is left out on purpose: it has no real user row to hold a phone
 * number or own a call.
 */
const CALLER_ROLES: Role[] = [...PHONE_BRIEFING_ROLES];

async function authorize(meetingId: string) {
  const auth = await requireRole(...CALLER_ROLES);
  if ("response" in auth) return { error: auth.response };
  const gate = await requireFeature("aiPhoneBriefingEnabled");
  if (gate) return { error: gate };

  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId) {
    return { error: NextResponse.json({ error: "Tenant context missing" }, { status: 400 }) };
  }
  // Who may be called about which meeting — shared with the MCP connector's
  // call tool, so the two cannot disagree (src/ee/voice/place-call.ts).
  const access = await checkBriefingAccess({ tenantId, plan, user: auth.user }, meetingId);
  if (!access.ok) {
    return { error: NextResponse.json({ error: access.error }, { status: access.status }) };
  }
  return { user: auth.user, db: await getTenantDb(), tenantId };
}

// GET /api/meetings/[id]/phone-briefing — the number on file (to prefill the
// dialog) and this user's latest call about this meeting, for status polling.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id);
  if ("error" in result) return result.error;
  const { user, db } = result;

  const [row, latest] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, user.id), columns: { phone: true } }),
    db.query.phoneCalls.findFirst({
      where: and(eq(phoneCalls.meetingId, id), eq(phoneCalls.userId, user.id)),
      orderBy: [desc(phoneCalls.createdAt)],
      columns: { id: true, status: true, createdAt: true },
    }),
  ]);

  return NextResponse.json({
    phone: row?.phone ?? null,
    call: latest ?? null,
  });
}

// POST /api/meetings/[id]/phone-briefing  { phone } — place the call.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id);
  if ("error" in result) return result.error;
  const { user } = result;

  let body: { phone?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const phone = normalizePhoneNumber(body.phone);
  if (!phone) {
    return NextResponse.json(
      { error: "Enter a 10-digit phone number, or an international number starting with +." },
      { status: 400 }
    );
  }

  // Asking for the call is the consent to be called at this number, and the
  // number is remembered only because they typed it themselves.
  const placed = await placeBriefingCall({
    tenantId: result.tenantId,
    userId: user.id,
    meetingId: id,
    phone,
    rememberPhone: true,
    origin: publicOrigin(request),
  });
  if (!placed.ok) {
    return NextResponse.json(
      { error: placed.error },
      { status: placed.status, headers: placed.headers }
    );
  }
  return NextResponse.json(
    { call: { id: placed.callId, status: "queued" }, phone: formatPhoneNumber(phone) },
    { status: 202 }
  );
}

// DELETE /api/meetings/[id]/phone-briefing — hang up this user's live call
// about this meeting, from the dialog. Whatever state Twilio reports back is
// written straight to the row, so the dialog shows "ended" without waiting on
// the status callback; the callback then fills in the duration.
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id);
  if ("error" in result) return result.error;
  const { user, db } = result;

  const call = await db.query.phoneCalls.findFirst({
    where: and(eq(phoneCalls.meetingId, id), eq(phoneCalls.userId, user.id)),
    orderBy: [desc(phoneCalls.createdAt)],
    columns: { id: true, status: true, twilioCallSid: true, connectedAt: true },
  });
  if (!call || TERMINAL_CALL_STATUSES.has(call.status) || call.status === "voicemail") {
    return NextResponse.json({ error: "There is no call in progress." }, { status: 404 });
  }

  let status = "canceled";
  if (call.twilioCallSid) {
    const twilio = await getTwilioConfig();
    if (!twilio) {
      return NextResponse.json(
        { error: "Phone briefings are not set up on this platform yet." },
        { status: 503 }
      );
    }
    const answered = call.connectedAt !== null || ["in-progress", "answered"].includes(call.status);
    try {
      status = (await hangUpTwilioCall(twilio, call.twilioCallSid, answered)) ?? status;
    } catch (err) {
      console.error(
        "[/api/meetings/[id]/phone-briefing] hang up failed:",
        err instanceof Error ? err.message : err
      );
      return NextResponse.json({ error: "Could not hang up. Please hang up your phone." }, { status: 502 });
    }
  }
  // No SID means Twilio was never reached (or the request that would have
  // stored it failed), so there is no live call to end — only the row.

  if (TERMINAL_CALL_STATUSES.has(status)) {
    await db
      .update(phoneCalls)
      .set({ status, endedAt: new Date() })
      .where(eq(phoneCalls.id, call.id));
  }
  return NextResponse.json({ call: { id: call.id, status } });
}
