/**
 * Turning one inbound-email webhook body into the few fields intake needs.
 *
 * ── Where the body comes from, and the tolerant field lookup ────────
 *
 * The sender is our own Email Worker (`services/email-intake`), so the shape is
 * one we control: `services/email-intake/fixtures/delivery.json` is the example
 * both sides' tests hold to, and `payload.test.ts` runs it through this module.
 *
 * The lookups below still accept several spellings of each field. That was
 * written when the sender was a third-party provider whose payload could not be
 * seen, and it is kept because it costs nothing and would let a different
 * transport (another provider, an SMS bridge) post here without a rewrite. It is
 * no longer what the Worker relies on: the names the Worker uses are the first
 * in each list.
 *
 * Nothing in this module trusts what it reads. The addresses it returns are
 * checked against the tenant registry and the district's own user list before
 * anything is written (see intake.ts).
 */
import { htmlToPlainText } from "@/lib/pdf/toc-generator";
import type { InboundAttachment } from "./attachments";

export interface NormalizedInboundEmail {
  /** The message's Message-ID — the idempotency key. */
  messageId: string;
  from: string;
  to: string[];
  subject: string;
  /** Plain text with quoted history and signatures trimmed off. */
  body: string;
  headers: Record<string, string>;
  /**
   * Everything attached to the email: its name, its size, and — when the
   * Worker had room for it — its bytes.
   *
   * Every file is listed even when it cannot be stored, because a name in the
   * item's board-only note is what turns "your email had a file on it" from
   * something nobody ever learns into something the reviewer can act on. What
   * is actually stored is decided by `planAttachments` (./attachments.ts), not
   * here: this only reports what arrived.
   */
  attachments: InboundAttachment[];
}

/** A body longer than this is a forwarded thread, not a note. */
const MAX_BODY_CHARS = 4000;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstString(source: Json, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function stringList(source: Json, keys: string[]): string[] {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return [value.trim()];
    if (Array.isArray(value)) {
      const items = value
        .map((v) => (typeof v === "string" ? v : isObject(v) ? firstString(v, ["address", "email"]) : ""))
        .filter(Boolean);
      if (items.length > 0) return items;
    }
  }
  return [];
}

/**
 * Headers arrive either as `{name, value}` records or as a plain object.
 * Normalized to lowercase keys so lookups don't have to guess the casing a
 * particular sending client used.
 */
function normalizeHeaders(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isObject(entry)) continue;
      const name = firstString(entry, ["name", "key"]).toLowerCase();
      const headerValue = firstString(entry, ["value"]);
      if (name) out[name] = headerValue;
    }
  } else if (isObject(value)) {
    for (const [name, headerValue] of Object.entries(value)) {
      if (typeof headerValue === "string") out[name.toLowerCase()] = headerValue;
    }
  }
  return out;
}

/**
 * Cut quoted history, forwarded threads, and signatures off the bottom.
 *
 * A superintendent replying from a phone sends four words on top of a hundred
 * lines of thread. Those hundred lines are someone else's words, they are what
 * would carry an instruction the sender never wrote into the model's context,
 * and they are billed by the token. Keep the top.
 */
export function trimQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cutters: RegExp[] = [
    /^\s*On .+ wrote:\s*$/i,
    /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i,
    /^\s*_{10,}\s*$/,
    /^\s*From:\s.+$/i,
    /^\s*Sent from my /i,
    /^\s*Get Outlook for /i,
    /^--\s*$/,
    /^\s*>/,
  ];
  const cut = lines.findIndex((line) => cutters.some((re) => re.test(line)));
  const kept = cut === -1 ? lines : lines.slice(0, cut);
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_BODY_CHARS);
}

/**
 * Whether this message was sent by a machine and must not be answered.
 *
 * The intake address both receives and replies, so a bounce or vacation
 * responder answered in kind is an infinite loop between two mail servers with
 * a draft agenda item minted on every lap.
 */
export function isAutomatedMessage(
  headers: Record<string, string>,
  from: string,
  subject: string
): boolean {
  const autoSubmitted = headers["auto-submitted"]?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (headers["x-autoreply"] || headers["x-autorespond"]) return true;
  if (headers["list-id"] || headers["list-unsubscribe"]) return true;
  const precedence = headers["precedence"]?.toLowerCase();
  if (precedence === "bulk" || precedence === "auto_reply" || precedence === "junk") return true;
  // An empty Return-Path is how a bounce says it is a bounce.
  if (headers["return-path"]?.trim() === "<>") return true;
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from)) return true;
  if (/^\s*(auto(matic)?\s*reply|out of office|undeliverable|delivery status)/i.test(subject)) {
    return true;
  }
  return false;
}

/** More entries than this is not an email; the rest are not read. `planAttachments`
 *  enforces the real limit on how many are stored. */
const MAX_LISTED_ATTACHMENTS = 50;

/**
 * The delivery's attachment list.
 *
 * An attachment with no usable name still gets an entry — the point of the
 * list is that the reviewer knows something was attached, and a nameless file
 * dropping out of it would defeat that.
 *
 * `content` is base64 when the Worker sent the bytes. Its decoded length is
 * taken as the size, over any declared one: the bytes are what would be stored.
 * An empty string is content (an empty file), not absence — the two are
 * reported differently downstream.
 */
function inboundAttachments(value: unknown): InboundAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_LISTED_ATTACHMENTS).map((entry): InboundAttachment => {
    const name = isObject(entry)
      ? firstString(entry, ["filename", "file_name", "fileName", "name"])
      : typeof entry === "string"
        ? entry.trim()
        : "";
    const filename = name.slice(0, 255) || "(unnamed file)";
    if (!isObject(entry)) return { filename, size: 0, content: null };

    if (typeof entry["content"] === "string") {
      const content = Buffer.from(entry["content"], "base64");
      return { filename, size: content.length, content };
    }
    const declared = entry["size"];
    const size = typeof declared === "number" && Number.isFinite(declared) && declared >= 0 ? Math.floor(declared) : 0;
    return { filename, size, content: null };
  });
}

/**
 * Whether the receiving server said this message failed sender authentication.
 *
 * Rejects only on an explicit `dkim=fail` / `spf=fail` / `dmarc=fail` in
 * `Authentication-Results`. An absent header is NOT treated as a failure:
 * plenty of legitimate internal mail arrives without one, and a district whose
 * relay does not stamp results would find the feature simply never works. This
 * raises the cost of a forgery; the guarantees are in intake.ts, which will
 * only ever produce a draft item for a sender it recognises.
 */
export function failsSenderAuthentication(headers: Record<string, string>): boolean {
  const results = headers["authentication-results"];
  if (!results) return false;
  return /\b(dkim|spf|dmarc)=fail\b/i.test(results);
}

/**
 * Extract what intake needs, or null when the body is not a received-email
 * event this route can act on.
 */
export function normalizeInboundEmail(raw: unknown): NormalizedInboundEmail | null {
  if (!isObject(raw)) return null;

  const eventType = firstString(raw, ["type", "event"]);
  // An unfamiliar event type is not an error — a webhook subscribed to more
  // than one event still delivers here, and the extra ones are simply not ours.
  if (eventType && !eventType.includes("received") && !eventType.includes("inbound")) {
    return null;
  }

  const data = isObject(raw["data"]) ? (raw["data"] as Json) : raw;
  const headers = normalizeHeaders(data["headers"] ?? data["header"]);

  const messageId =
    firstString(data, ["email_id", "emailId", "message_id", "messageId", "id"]) ||
    headers["message-id"];
  if (!messageId) return null;

  const from = firstString(data, ["from", "sender", "from_email", "fromEmail"]) || headers["from"];
  const to = stringList(data, ["to", "recipient", "recipients", "to_email", "toEmail"]);
  const cc = stringList(data, ["cc"]);
  if (!from || (to.length === 0 && cc.length === 0)) return null;

  const text = firstString(data, ["text", "plain", "text_body", "textBody", "body_plain"]);
  const html = firstString(data, ["html", "html_body", "htmlBody", "body_html"]);
  const body = trimQuotedReply(text || (html ? htmlToPlainText(html) : ""));

  const attachments = data["attachments"];

  return {
    messageId,
    from,
    to: [...to, ...cc],
    subject: firstString(data, ["subject"]) || headers["subject"] || "",
    body,
    headers,
    attachments: inboundAttachments(attachments),
  };
}
