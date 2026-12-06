import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls } from "@/lib/db/schema";
import {
  TERMINAL_CALL_STATUSES,
  answeredByMachine,
  getTwilioConfig,
  redirectTwilioCall,
  verifyCallToken,
  voicemailTwiml,
} from "@/ee";
import { readTwilioWebhook } from "../_twilio-request";

/**
 * POST /api/webhooks/voice/amd?token=… — Twilio's asynchronous answering-
 * machine verdict. The call is already connected to the agent by the time
 * this arrives (a few seconds after pickup); a human verdict needs nothing,
 * and a machine verdict switches the live call to the voicemail message,
 * which also closes the bridge's stream so the agent stops talking to it.
 *
 * Verifies the token but not the capability, like the status route: a
 * district switching the feature off mid-call should still get a voicemail
 * handled cleanly rather than left talking to the machine.
 */

export async function POST(request: NextRequest) {
  const webhook = await readTwilioWebhook(request);
  if (!webhook) return NextResponse.json({ error: "Invalid signature" }, { status: 403 });

  const claims = verifyCallToken(webhook.token);
  const callSid = webhook.params.CallSid;
  if (!claims || !callSid || !answeredByMachine(webhook.params.AnsweredBy)) {
    return new NextResponse(null, { status: 204 });
  }

  const db = await getTenantDb(claims.tenantId);
  const call = await db.query.phoneCalls.findFirst({
    where: eq(phoneCalls.id, claims.callId),
    columns: { kind: true, status: true, twilioCallSid: true },
  });
  // The verdict must be about this row's call, and the call must still be live.
  if (!call || call.twilioCallSid !== callSid || TERMINAL_CALL_STATUSES.has(call.status)) {
    return new NextResponse(null, { status: 204 });
  }

  await db.update(phoneCalls).set({ status: "voicemail" }).where(eq(phoneCalls.id, claims.callId));

  const twilio = await getTwilioConfig();
  if (twilio) {
    try {
      await redirectTwilioCall(twilio, callSid, voicemailTwiml(call.kind === "feature_request" ? "feature_request" : "briefing"));
    } catch (err) {
      // The call may already have ended; the status callback records that.
      console.error("[/api/webhooks/voice/amd] failed to redirect call to voicemail:", err);
    }
  }
  return new NextResponse(null, { status: 204 });
}
