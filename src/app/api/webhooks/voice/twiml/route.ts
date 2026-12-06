import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls } from "@/lib/db/schema";
import {
  answeredByMachine,
  connectStreamTwiml,
  getBridgeConfig,
  publicOrigin,
  resolveCallToken,
  sayAndHangUpTwiml,
  voicemailTwiml,
} from "@/ee";
import { readTwilioWebhook } from "../_twilio-request";

/**
 * POST /api/webhooks/voice/twiml?token=… — Twilio asks what to do with an
 * answered phone-briefing call, the moment it is answered. The call goes
 * straight to the voice bridge: answering-machine detection is asynchronous
 * (see placeTwilioCall), and a machine verdict arriving later is handled by
 * /api/webhooks/voice/amd. The AnsweredBy branch below only fires if Twilio
 * ever sends a verdict with this request.
 */

function xml(body: string): NextResponse {
  return new NextResponse(body, { headers: { "Content-Type": "text/xml" } });
}

export async function POST(request: NextRequest) {
  const webhook = await readTwilioWebhook(request);
  if (!webhook) return NextResponse.json({ error: "Invalid signature" }, { status: 403 });

  const resolved = await resolveCallToken(webhook.token);
  const bridge = await getBridgeConfig();
  if (!resolved || !bridge || !webhook.token) {
    return xml(sayAndHangUpTwiml("Sorry, this call is no longer available. Goodbye."));
  }

  const db = await getTenantDb(resolved.tenantId);
  if (answeredByMachine(webhook.params.AnsweredBy)) {
    await db
      .update(phoneCalls)
      .set({ status: "voicemail" })
      .where(eq(phoneCalls.id, resolved.call.id));
    return xml(voicemailTwiml(resolved.kind));
  }

  return xml(connectStreamTwiml(bridge.streamUrl, webhook.token, publicOrigin(request)));
}
