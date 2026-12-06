import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls } from "@/lib/db/schema";
import { TERMINAL_CALL_STATUSES, verifyCallToken } from "@/ee";
import { readTwilioWebhook } from "../_twilio-request";

/**
 * POST /api/webhooks/voice/status?token=… — Twilio's call-progress callback.
 * Keeps `phoneCalls.status` current so the dialog can show ringing / connected
 * / ended, and records the duration Twilio bills for.
 *
 * Verifies the token but deliberately does not re-check the capability the
 * way resolveCallToken does: a district switching the feature off mid-call
 * should still get an accurate record of that call ending.
 */

export async function POST(request: NextRequest) {
  const webhook = await readTwilioWebhook(request);
  if (!webhook) return NextResponse.json({ error: "Invalid signature" }, { status: 403 });

  const claims = verifyCallToken(webhook.token);
  const status = webhook.params.CallStatus;
  if (!claims || !status) return new NextResponse(null, { status: 204 });

  const db = await getTenantDb(claims.tenantId);
  const call = await db.query.phoneCalls.findFirst({
    where: eq(phoneCalls.id, claims.callId),
    columns: { status: true },
  });
  if (!call) return new NextResponse(null, { status: 204 });

  const terminal = TERMINAL_CALL_STATUSES.has(status);
  const duration = Number.parseInt(webhook.params.CallDuration ?? "", 10);
  await db
    .update(phoneCalls)
    .set({
      // A voicemail call still "completes" in Twilio's terms; keep the more
      // useful answer for the person who asked for it.
      status: call.status === "voicemail" ? "voicemail" : status,
      ...(terminal ? { endedAt: new Date() } : {}),
      ...(Number.isFinite(duration) ? { durationSeconds: duration } : {}),
    })
    .where(eq(phoneCalls.id, claims.callId));

  return new NextResponse(null, { status: 204 });
}
