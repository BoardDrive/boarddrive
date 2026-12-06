/**
 * A parsed email → the JSON the app's `/api/inbound/email` route reads.
 *
 * This is the wire contract. The receiving side is
 * `normalizeInboundEmail` in `src/lib/agenda-intake/payload.ts`, and
 * `fixtures/delivery.json` is the one example both test suites hold this file
 * and that one to. Change a field here and a test fails over there.
 *
 * Deliberately not a pass-through of the whole message. The app needs a
 * sender, the address it was sent to, a subject, a body, a message id, the
 * handful of headers that identify machine-sent mail, and the attachments.
 * Everything else — the Received chain, the HTML when there is a plain-text
 * part — stays here, which keeps the POST small.
 *
 * ── The size budget ─────────────────────────────────────────────────
 *
 * Attachment bytes travel in this same JSON, base64-encoded, and Vercel refuses
 * a request body over 4.5 MB. `MAX_ATTACHMENT_BYTES` of file plus a note that is
 * itself capped fits with room to spare (3 MB becomes 4 MB of base64). A file
 * that does not fit is still listed, with its name and true size, but without
 * `content` — so the app can say "too large" instead of silently losing it.
 * `src/lib/agenda-intake/attachments.ts` keeps the same number.
 */
import type { Address, Email } from "postal-mime";
import { bytesToBase64 } from "./base64.ts";

/** Above this the message is refused at the Worker rather than parsed. Cloudflare
 *  accepts up to 25 MiB, but the files are never used (only their names are) and
 *  a Worker holding a 25 MiB message and its parsed copy is close to its memory
 *  ceiling. */
export const MAX_RAW_BYTES = 10 * 1024 * 1024;

/** A body longer than this is a forwarded thread or a newsletter, not a note.
 *  The app trims to a few thousand characters anyway, and this is capped low so
 *  the body cannot eat the attachment budget's headroom under the request limit. */
const MAX_BODY_CHARS = 50_000;

const MAX_SUBJECT_CHARS = 500;

/** Raw bytes of attachment content sent in one delivery. See the header. */
export const MAX_ATTACHMENT_BYTES = 3_000_000;

/** The headers the app's loop guards and authentication check read. */
const FORWARDED_HEADERS = new Set([
  "auto-submitted",
  "x-autoreply",
  "x-autorespond",
  "list-id",
  "list-unsubscribe",
  "precedence",
  "authentication-results",
]);

export interface Envelope {
  /** SMTP MAIL FROM — empty for a bounce. */
  from: string;
  /** SMTP RCPT TO — keeps a `+detail` part, which is where the district lives. */
  to: string;
}

export interface Delivery {
  type: "email.received";
  data: {
    message_id: string;
    from: string;
    to: string[];
    subject: string;
    text: string;
    html?: string;
    headers: { name: string; value: string }[];
    attachments: DeliveredAttachment[];
  };
}

export interface DeliveredAttachment {
  filename: string;
  /** The file's true size in bytes, whether or not `content` was sent. */
  size: number;
  /** Base64. Absent when the file did not fit in the delivery's budget. */
  content?: string;
}

function mailboxes(list: Address[] | undefined): string[] {
  const out: string[] = [];
  for (const entry of list ?? []) {
    if (entry.address) out.push(entry.address);
    else for (const member of entry.group ?? []) if (member.address) out.push(member.address);
  }
  return out;
}

/** Always quoted, so the app's `displayName()` recovers the name whatever
 *  punctuation is in it. */
function formatFrom(parsed: Email, envelope: Envelope): string {
  const from = parsed.from;
  const address = from?.address ?? from?.group?.[0]?.address;
  if (!address) return envelope.from;
  const name = (from?.name ?? "").replace(/["\\<>]/g, "").trim();
  return name ? `"${name}" <${address}>` : address;
}

function contentBytes(content: Email["attachments"][number]["content"]): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
}

/**
 * The attachments, with bytes for as many as fit the budget.
 *
 * Inline images with a Content-ID are signature logos and pasted pictures, not
 * attachments — listing "image001.png" would tell the reviewer a file went
 * missing when nobody attached one.
 *
 * First come, first kept: files are taken in the order they were attached, and
 * a file too big for what remains is passed over, not treated as the end — a
 * small file behind a huge one still makes it.
 */
function deliveredAttachments(parsed: Email): DeliveredAttachment[] {
  let spent = 0;
  return parsed.attachments
    .filter((a) => !(a.disposition === "inline" && a.contentId))
    .map((a): DeliveredAttachment => {
      const bytes = contentBytes(a.content);
      const filename = (a.filename ?? "").slice(0, 255);
      if (spent + bytes.byteLength > MAX_ATTACHMENT_BYTES) {
        return { filename, size: bytes.byteLength };
      }
      spent += bytes.byteLength;
      return { filename, size: bytes.byteLength, content: bytesToBase64(bytes) };
    });
}

export function buildDelivery(envelope: Envelope, parsed: Email, fallbackMessageId: string): Delivery {
  // Envelope recipient first: it is the address the mail was actually delivered
  // to, so it is the one that names the district even when the message was
  // BCC'd or forwarded and the To: header says something else.
  const to = [
    ...new Set([envelope.to, ...mailboxes(parsed.to), ...mailboxes(parsed.cc)].filter(Boolean)),
  ];

  const text = (parsed.text ?? "").slice(0, MAX_BODY_CHARS);

  const headers = parsed.headers
    .filter((h) => FORWARDED_HEADERS.has(h.key))
    .map((h) => ({ name: h.key, value: h.value }));
  // From the envelope, not the message: a bounce is "sent" from the null
  // sender, and this is the one place that says so reliably.
  headers.push({ name: "return-path", value: envelope.from ? `<${envelope.from}>` : "<>" });

  const attachments = deliveredAttachments(parsed);

  return {
    type: "email.received",
    data: {
      message_id: parsed.messageId?.trim() || fallbackMessageId,
      from: formatFrom(parsed, envelope),
      to,
      subject: (parsed.subject ?? "").slice(0, MAX_SUBJECT_CHARS),
      text,
      // Only when there is no plain-text part; the app converts it.
      ...(text.trim() ? {} : parsed.html ? { html: parsed.html.slice(0, MAX_BODY_CHARS) } : {}),
      headers,
      attachments,
    },
  };
}
