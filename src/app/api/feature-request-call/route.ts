import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantContext } from "@/lib/tenant";
import { phoneCalls, users } from "@/lib/db/schema";
import {
  TERMINAL_CALL_STATUSES,
  checkFeatureRequestAccess,
  formatPhoneNumber,
  getTwilioConfig,
  hangUpTwilioCall,
  normalizePhoneNumber,
  placeFeatureRequestCall,
  publicOrigin,
} from "@/ee";

/**
 * "Request a feature by phone" — the voice agent phones a superuser, asks
 * about the feature they want, and emails the confirmed summary to the
 * operator with a copy to them. See src/ee/voice/feature-request.ts.
 *
 * Gated by the platform switch `featureRequestCallsEnabled`, not a registry
 * capability: it is feedback to the operator on every plan, not something a
 * district buys. Superusers only, and never while impersonating — the call
 * would ring the real person's phone.
 */
async function authorize() {
  const auth_ = await requireRole("SUPERUSER");
  if ("response" in auth_) return { error: auth_.response };

  const session = await auth();
  const access = await checkFeatureRequestAccess({
    user: auth_.user,
    impersonating: !!session?.user?.impersonator,
  });
  if (!access.ok) {
    return { error: NextResponse.json({ error: access.error }, { status: access.status }) };
  }
  const { id: tenantId } = await getTenantContext();
  if (!tenantId) {
    return { error: NextResponse.json({ error: "Tenant context missing" }, { status: 400 }) };
  }
  return { user: auth_.user, db: await getTenantDb(), tenantId };
}

const ownLatestCall = (userId: string) =>
  and(eq(phoneCalls.userId, userId), eq(phoneCalls.kind, "feature_request"));

// GET /api/feature-request-call — the number on file (to prefill the dialog)
// and this user's latest feature-request call, for status polling.
export async function GET() {
  const result = await authorize();
  if ("error" in result) return result.error;
  const { user, db } = result;

  const [row, latest] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, user.id), columns: { phone: true } }),
    db.query.phoneCalls.findFirst({
      where: ownLatestCall(user.id),
      orderBy: [desc(phoneCalls.createdAt)],
      columns: { id: true, status: true, createdAt: true },
    }),
  ]);
  return NextResponse.json({ phone: row?.phone ?? null, call: latest ?? null });
}

// POST /api/feature-request-call  { phone } — place the call.
export async function POST(request: NextRequest) {
  const result = await authorize();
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

  const placed = await placeFeatureRequestCall({
    tenantId: result.tenantId,
    userId: user.id,
    phone,
    rememberPhone: true,
    origin: publicOrigin(request),
  });
  if (!placed.ok) {
    return NextResponse.json({ error: placed.error }, { status: placed.status, headers: placed.headers });
  }
  return NextResponse.json(
    { call: { id: placed.callId, status: "queued" }, phone: formatPhoneNumber(phone) },
    { status: 202 }
  );
}

// DELETE /api/feature-request-call — hang up this user's live feature-request call.
export async function DELETE() {
  const result = await authorize();
  if ("error" in result) return result.error;
  const { user, db } = result;

  const call = await db.query.phoneCalls.findFirst({
    where: ownLatestCall(user.id),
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
      return NextResponse.json({ error: "Phone calls are not set up on this platform yet." }, { status: 503 });
    }
    const answered = call.connectedAt !== null || ["in-progress", "answered"].includes(call.status);
    try {
      status = (await hangUpTwilioCall(twilio, call.twilioCallSid, answered)) ?? status;
    } catch (err) {
      console.error("[/api/feature-request-call] hang up failed:", err instanceof Error ? err.message : err);
      return NextResponse.json({ error: "Could not hang up. Please hang up your phone." }, { status: 502 });
    }
  }
  if (TERMINAL_CALL_STATUSES.has(status)) {
    await db.update(phoneCalls).set({ status, endedAt: new Date() }).where(eq(phoneCalls.id, call.id));
  }
  return NextResponse.json({ call: { id: call.id, status } });
}
