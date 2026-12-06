import type { NextRequest } from "next/server";
import { getTwilioConfig, publicOrigin, validateTwilioSignature } from "@/ee";

/**
 * Read a Twilio webhook and verify it really came from Twilio.
 *
 * The signature covers the exact URL Twilio requested, which is the one the
 * phone-briefing route built from `publicOrigin()` — so it is rebuilt from the
 * same origin here, never from the Host header. Returns null when the request
 * cannot be trusted; callers answer 403 and do nothing else.
 */
export async function readTwilioWebhook(
  request: NextRequest
): Promise<{ params: Record<string, string>; token: string | null } | null> {
  const twilio = await getTwilioConfig();
  if (!twilio) return null;

  const form = await request.formData();
  const params: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") params[key] = value;
  }
  const url = `${publicOrigin(request)}${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (!validateTwilioSignature(twilio.authToken, url, params, request.headers.get("x-twilio-signature"))) {
    return null;
  }
  return { params, token: request.nextUrl.searchParams.get("token") };
}
