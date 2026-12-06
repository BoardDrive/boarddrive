/**
 * The small slice of Twilio the phone briefing needs: place a call, verify a
 * webhook really came from Twilio, and answer with TwiML.
 *
 * Plain fetch rather than the Twilio SDK — three endpoints do not justify a
 * dependency that large, and the signature check is the one piece that has to
 * be exactly right either way (it is tested against Twilio's published
 * example in twilio.test.ts).
 */
import crypto from "node:crypto";
import type { PhoneCallKind } from "./call-kinds";

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

/** E.164: "+", a non-zero country-code digit, up to 15 digits in all. */
const E164_RE = /^\+[1-9]\d{7,14}$/;

/**
 * Normalize what a person typed into E.164, or null.
 *
 * A bare 10-digit number (or 11 starting with 1) is read as North American,
 * because that is who this product serves; anything else must already carry
 * its "+" and country code.
 */
export function normalizePhoneNumber(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) {
    const candidate = `+${digits}`;
    return E164_RE.test(candidate) ? candidate : null;
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

/** "+16305551234" → "(630) 555-1234" for NANP numbers; others unchanged. */
export function formatPhoneNumber(e164: string): string {
  const m = e164.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/**
 * Twilio's request signature: HMAC-SHA1 over the full URL Twilio requested,
 * followed by each POST parameter's name and value, sorted by name.
 * https://www.twilio.com/docs/usage/security#validating-requests
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>
): string {
  const data =
    url +
    Object.keys(params)
      .sort()
      .map((k) => k + params[k])
      .join("");
  return crypto.createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function validateTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | null | undefined
): boolean {
  if (!signature) return false;
  const expected = computeTwilioSignature(authToken, url, params);
  if (signature.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

interface PlaceCallArgs {
  to: string;
  /** TwiML webhook Twilio fetches once the call is answered. */
  twimlUrl: string;
  statusCallbackUrl: string;
  /** Where Twilio posts the answering-machine verdict (AnsweredBy). */
  amdCallbackUrl: string;
}

/**
 * Start an outbound call. Returns the Call SID.
 *
 * Answering-machine detection runs ASYNCHRONOUSLY (`AsyncAmd=true`). Twilio
 * fetches `twimlUrl` the moment the call is answered, so the person hears the
 * agent within a second or two, and posts its human-vs-machine verdict to
 * `amdCallbackUrl` a few seconds later. Synchronous detection held the call
 * silent for ~5 seconds after pickup while Twilio listened — most of the
 * delay testers noticed. On a machine verdict the AMD route redirects the
 * live call to the voicemail message (`redirectTwilioCall`).
 *
 * Nothing still opens the realtime session while the phone is ringing: TwiML
 * is only fetched on answer, and the Gateway gives a session 30 seconds to
 * receive its first message.
 */
export async function placeTwilioCall(config: TwilioConfig, args: PlaceCallArgs): Promise<string> {
  const body = new URLSearchParams();
  body.set("To", args.to);
  body.set("From", config.fromNumber);
  body.set("Url", args.twimlUrl);
  body.set("Method", "POST");
  body.set("Timeout", "30");
  body.set("MachineDetection", "Enable");
  body.set("AsyncAmd", "true");
  body.set("AsyncAmdStatusCallback", args.amdCallbackUrl);
  body.set("AsyncAmdStatusCallbackMethod", "POST");
  body.set("StatusCallback", args.statusCallbackUrl);
  body.set("StatusCallbackMethod", "POST");
  for (const event of ["initiated", "ringing", "answered", "completed"]) {
    body.append("StatusCallbackEvent", event);
  }

  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64");
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Calls.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    }
  );
  const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok || typeof json.sid !== "string") {
    throw new Error(`Twilio call failed (${res.status}): ${json.message ?? "no message"}`);
  }
  return json.sid;
}

/** POST to one call's resource — Twilio's only way to change a live call. Returns its new status. */
async function updateTwilioCall(
  config: TwilioConfig,
  callSid: string,
  params: Record<string, string>
): Promise<string | null> {
  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64");
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Calls/${encodeURIComponent(callSid)}.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    }
  );
  const json = (await res.json().catch(() => ({}))) as { message?: string; status?: string };
  if (!res.ok) {
    throw new Error(`Twilio call update failed (${res.status}): ${json.message ?? "no message"}`);
  }
  return json.status ?? null;
}

/**
 * Replace what a live call is doing with new TwiML — used to switch a call
 * that async detection says reached voicemail from the agent to the voicemail
 * message. Ending the <Connect> also closes the bridge's stream for it.
 */
export async function redirectTwilioCall(
  config: TwilioConfig,
  callSid: string,
  twimlDocument: string
): Promise<void> {
  await updateTwilioCall(config, callSid, { Twiml: twimlDocument });
}

/**
 * End a call from the app. Twilio splits this in two: `canceled` stops a call
 * still queued or ringing, `completed` hangs up one that was answered, and
 * each does nothing to a call in the other state. Our row's status can lag
 * Twilio's by a callback, so try the likely one first and the other if the
 * call is still live afterwards. Returns the call's final Twilio status.
 */
export async function hangUpTwilioCall(
  config: TwilioConfig,
  callSid: string,
  answered: boolean
): Promise<string | null> {
  const order = answered ? ["completed", "canceled"] : ["canceled", "completed"];
  let status: string | null = null;
  for (const next of order) {
    try {
      status = await updateTwilioCall(config, callSid, { Status: next });
    } catch (err) {
      // Twilio refuses the update that does not fit the call's state; the
      // other one is the one that applies.
      if (next === order[1]) throw err;
      continue;
    }
    if (status && TERMINAL_CALL_STATUSES.has(status)) return status;
  }
  return status;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function twiml(inner: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
}

/**
 * Hand the answered call to the voice bridge.
 *
 * The token rides as a <Parameter> rather than a query string: Twilio does not
 * pass query strings on a <Stream> url through to the WebSocket, and
 * parameters arrive in the stream's `start` message as `customParameters`.
 */
export function connectStreamTwiml(streamUrl: string, token: string, appOrigin?: string): string {
  // `app` tells a bridge that serves more than one deployment which one to
  // fetch this call's session from. The bridge only honours origins on its own
  // allowlist, so this is a hint, never an instruction.
  const app = appOrigin ? `<Parameter name="app" value="${xmlEscape(appOrigin)}"/>` : "";
  return twiml(
    `<Connect><Stream url="${xmlEscape(streamUrl)}">` +
      `<Parameter name="token" value="${xmlEscape(token)}"/>` +
      app +
      `</Stream></Connect>`
  );
}

export function sayAndHangUpTwiml(message: string): string {
  return twiml(`<Say>${xmlEscape(message)}</Say><Hangup/>`);
}

/** What voicemail hears instead of the agent. */
export function voicemailTwiml(kind: PhoneCallKind = "briefing"): string {
  return sayAndHangUpTwiml(
    kind === "feature_request"
      ? "Hello, this is the BoardDrive assistant calling about the feature request you asked to make by phone. Sorry we missed you. You can request another call from the account menu in BoardDrive. Goodbye."
      : "Hello, this is the board agenda assistant calling back with the briefing you requested. Sorry we missed you. You can request another call from the meeting's agenda page. Goodbye."
  );
}

/** Twilio's `AnsweredBy` values that mean nobody is listening live. */
export function answeredByMachine(answeredBy: string | null | undefined): boolean {
  return typeof answeredBy === "string" && (answeredBy.startsWith("machine") || answeredBy === "fax");
}

/** Twilio call statuses after which the call is over. */
export const TERMINAL_CALL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "busy",
  "failed",
  "no-answer",
  "canceled",
]);
