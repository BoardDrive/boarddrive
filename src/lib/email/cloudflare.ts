/**
 * Cloudflare Email Service — outbound mail over the REST API.
 *
 * We run on Vercel, not Workers, so this is the HTTP endpoint rather than the
 * `send_email` Workers binding. Plain `fetch`, no SDK: the request is one JSON
 * body and the response is the standard Cloudflare v4 envelope
 * (`{ success, errors: [{ code, message }], result }`).
 *
 * The sending domain must be onboarded in the Cloudflare account's Email
 * Service (which requires its DNS to be on Cloudflare), and the API token needs
 * the email-sending permission on that account.
 */
import type { OutgoingEmail } from "./send";

const API_BASE = "https://api.cloudflare.com/client/v4";

/** Cloudflare's cap on a whole message, attachments included (5 MiB). */
export const CLOUDFLARE_MAX_MESSAGE_BYTES = 5 * 1024 * 1024;

const SEND_TIMEOUT_MS = 20_000;

interface CloudflareCredentials {
  accountId: string;
  apiToken: string;
}

interface Mailbox {
  address: string;
  name?: string;
}

/**
 * `emailFrom` is stored the way Resend took it — `BoardDrive <noreply@x.org>`
 * or a bare address. Cloudflare's structured form is `{ address, name }`, so
 * split the display name off rather than trusting the API to parse it.
 */
export function parseMailbox(value: string): Mailbox {
  const trimmed = value.trim();
  const match = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(trimmed);
  if (!match) return { address: trimmed };
  const name = match[1].trim().replace(/^"(.*)"$/, "$1").trim();
  return name ? { address: match[2], name } : { address: match[2] };
}

const CONTENT_TYPES: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
};

function contentTypeFor(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** Build the JSON body. Exported for tests — the shape is the contract. */
export function buildCloudflarePayload(from: string, message: OutgoingEmail) {
  const body: Record<string, unknown> = {
    from: parseMailbox(from),
    to: message.to,
    subject: message.subject,
  };
  if (message.html) body.html = message.html;
  if (message.text) body.text = message.text;
  if (message.replyTo) body.reply_to = message.replyTo;
  if (message.headers && Object.keys(message.headers).length) body.headers = message.headers;
  if (message.attachments?.length) {
    body.attachments = message.attachments.map((a) => ({
      filename: a.filename,
      content: a.content.toString("base64"),
      type: a.contentType ?? contentTypeFor(a.filename),
      disposition: "attachment",
    }));
  }
  return body;
}

/**
 * Roughly what the message will weigh on the wire: base64 attachments plus
 * both bodies. Checked before sending so an oversized minutes email fails with
 * a reason a person can act on instead of an opaque provider rejection.
 */
export function estimateMessageBytes(message: OutgoingEmail): number {
  let bytes = Buffer.byteLength(message.subject, "utf8");
  if (message.html) bytes += Buffer.byteLength(message.html, "utf8");
  if (message.text) bytes += Buffer.byteLength(message.text, "utf8");
  for (const a of message.attachments ?? []) {
    bytes += Math.ceil(a.content.length / 3) * 4;
  }
  return bytes;
}

/**
 * A refusal from the Cloudflare API. The message is the log line; `codes` are
 * Cloudflare's numeric error codes, kept so a caller can tell the sender why
 * (see `recipientFailureMessage` in ./send).
 */
export class CloudflareEmailError extends Error {
  constructor(
    message: string,
    readonly codes: number[]
  ) {
    super(message);
    this.name = "CloudflareEmailError";
  }
}

/** Cloudflare: the recipient is on the account's suppression list. */
export const CLOUDFLARE_RECIPIENT_SUPPRESSED = 10205;

function errorCodes(json: unknown): number[] {
  if (!json || typeof json !== "object") return [];
  const errors = (json as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .map((e) => (e && typeof e === "object" ? Number((e as { code?: unknown }).code) : NaN))
    .filter((c) => Number.isFinite(c));
}

function describeErrors(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const errors = (json as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return errors
    .map((e) => {
      if (!e || typeof e !== "object") return String(e);
      const { code, message } = e as { code?: unknown; message?: unknown };
      return code !== undefined ? `${String(message)} (${String(code)})` : String(message);
    })
    .join("; ");
}

export async function sendViaCloudflare(
  creds: CloudflareCredentials,
  from: string,
  message: OutgoingEmail
): Promise<void> {
  const size = estimateMessageBytes(message);
  if (size > CLOUDFLARE_MAX_MESSAGE_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Email is too large to send (${mb} MB; Cloudflare Email Service allows 5 MB including attachments)`
    );
  }

  const res = await fetch(
    `${API_BASE}/accounts/${encodeURIComponent(creds.accountId)}/email/sending/send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildCloudflarePayload(from, message)),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }
  );

  const json: unknown = await res.json().catch(() => null);
  const success = !!json && typeof json === "object" && (json as { success?: unknown }).success === true;
  if (!res.ok || !success) {
    const detail = describeErrors(json) ?? `HTTP ${res.status}`;
    throw new CloudflareEmailError(`Cloudflare Email error: ${detail}`, errorCodes(json));
  }
}

/**
 * Health probe for /platform/services: is the token live? Tries the
 * account-token endpoint first (the kind scoped to one account), then the
 * user-token one. Proves the token is active, not that it carries the
 * email-sending permission — only a real send proves that.
 */
export async function verifyCloudflareToken(
  creds: CloudflareCredentials,
  timeoutMs: number
): Promise<{ ok: boolean; status: number }> {
  const urls = [
    `${API_BASE}/accounts/${encodeURIComponent(creds.accountId)}/tokens/verify`,
    `${API_BASE}/user/tokens/verify`,
  ];
  let status = 0;
  for (const url of urls) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${creds.apiToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    if (res.ok) return { ok: true, status };
  }
  return { ok: false, status };
}
