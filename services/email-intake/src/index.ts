/**
 * Cloudflare Email Worker for Email to Agenda.
 *
 * Email Routing has no HTTP webhook: mail can go to an address, to a Worker, or
 * nowhere. So this Worker is the whole of the "provider" side — it receives a
 * message on `agenda+<district>.<token>@<receiving domain>`, reduces it to the
 * few fields the app reads (see ./payload.ts), signs the body, and POSTs it to
 * `/api/inbound/email`. Every decision — which district, who may add what,
 * where it lands — is made there, not here. See docs/agenda-email-intake.md.
 *
 * ── What a non-2xx means ────────────────────────────────────────────
 *
 * The app answers 200 to nearly everything, including mail it drops (a
 * stranger, a bad token, an unknown district), so the sender of a message that
 * was merely unwelcome sees nothing. Only a real failure gets past that:
 *
 *   - the app is unreachable or errored → reject, so the sender gets a bounce
 *     saying it did not go through instead of believing it did
 *   - 401 (the signing secrets disagree) → the same, and it is logged loudly
 *
 * A rejection is a permanent SMTP error and Cloudflare does not retry the
 * message, which is why the bounce is worth having.
 */
import PostalMime from "postal-mime";
import { buildDelivery, MAX_RAW_BYTES } from "./payload.ts";
import { signDelivery } from "./sign.ts";

/** The slice of Cloudflare's ForwardableEmailMessage this Worker uses. Declared
 *  locally rather than pulling in @cloudflare/workers-types, whose globals
 *  collide with the Node types the tests run under. */
export interface InboundMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

export interface Env {
  /** e.g. https://app.boarddrive.com/api/inbound/email */
  INTAKE_URL: string;
  /** Same value as the app's "Worker signing secret" platform setting. */
  WEBHOOK_SECRET: string;
}

const POST_TIMEOUT_MS = 25_000;

/** Response headers worth reading when the app's answer was not a success. They
 *  say WHO answered: the app, Vercel's edge (`x-vercel-mitigated`), or Cloudflare. */
const REFUSAL_HEADERS = [
  "server",
  "content-type",
  "retry-after",
  "x-vercel-mitigated",
  "x-vercel-id",
  "cf-ray",
  "cf-mitigated",
] as const;

/**
 * One line describing a refused delivery, for `wrangler tail`.
 *
 * A bare "app answered 429" cannot tell the app's own rate limit from a firewall
 * or bot challenge in front of it, and they are fixed in different places. This
 * is response-side only: nothing from the request — no signature, no body — is
 * included, and the body is cut short and flattened to one line.
 */
async function describeRefusal(response: Response): Promise<string> {
  const headers = REFUSAL_HEADERS.flatMap((name) => {
    const value = response.headers.get(name);
    return value ? [`${name}=${value}`] : [];
  });
  let body = "";
  try {
    body = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
  } catch {
    // The status is the important part; an unreadable body changes nothing.
  }
  return `[${headers.join("; ")}] body: ${body || "(empty)"}`;
}

const NOT_CONFIGURED = "Email to Agenda is not set up for this address yet.";

const TRY_AGAIN =
  "Your email could not be added to the agenda right now. Please add the item in BoardDrive directly.";

export default {
  async email(message: InboundMessage, env: Env): Promise<void> {
    if (!env.INTAKE_URL || !env.WEBHOOK_SECRET) {
      console.error("[email-intake] INTAKE_URL or WEBHOOK_SECRET is not set");
      message.setReject(NOT_CONFIGURED);
      return;
    }
    if (message.rawSize > MAX_RAW_BYTES) {
      message.setReject(
        "This email is too large for Email to Agenda (10 MB limit). Send the note without attachments and upload the files in BoardDrive."
      );
      return;
    }

    const parsed = await PostalMime.parse(message.raw);
    const delivery = buildDelivery(
      { from: message.from, to: message.to },
      parsed,
      // A message with no Message-ID has nothing to dedupe on, and Cloudflare
      // does not redeliver, so a fresh id is right.
      `cf-${crypto.randomUUID()}`
    );

    const body = JSON.stringify(delivery);
    const id = `msg_${crypto.randomUUID()}`;
    const timestamp = Math.floor(Date.now() / 1000);

    let response: Response;
    try {
      response = await fetch(env.INTAKE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "boarddrive-email-intake",
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": await signDelivery(env.WEBHOOK_SECRET, id, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
    } catch (err) {
      console.error("[email-intake] could not reach the app:", err);
      message.setReject(TRY_AGAIN);
      return;
    }

    if (!response.ok) {
      console.error(
        `[email-intake] app answered ${response.status}${
          response.status === 401 ? " — WEBHOOK_SECRET does not match the app's setting" : ""
        } ${await describeRefusal(response)}`
      );
      message.setReject(TRY_AGAIN);
    }
  },
};
