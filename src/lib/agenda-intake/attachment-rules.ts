/**
 * Files attached to an emailed note.
 *
 * ── What this is allowed to do ──────────────────────────────────────
 *
 * An email is the least authenticated way anything gets into a district's
 * database: `From:` is forgeable, and the address token only keeps out people
 * who do not know it. So a file arriving this way is treated as untrusted
 * input, and the rules below are narrower than an authenticated upload's:
 *
 *   - only the types the upload dialog offers, decided from the FILE NAME's
 *     extension and then checked against the file's own first bytes — the
 *     declared content type is never read, because the sender chose it
 *   - at most a handful of files, and a small total
 *   - stored BOARD-ONLY: a forged email can put a file on a draft item, but
 *     cannot put it in front of the public. Someone has to open the item and
 *     make it public on purpose.
 *   - stored without AI, always. Every file goes through the no-AI ingest
 *     (`ingestAttachmentBasic`) first, and its filename is scrubbed of personal
 *     information locally. It is read by AI only afterwards, in a background job,
 *     and only where the district's consent mode already answers for everyone:
 *     "always", on public content (`ai-eligibility.ts`). "Ask" means a person is
 *     asked, and there is no one to ask in an email. Nothing about the message
 *     can change this decision: it is read from the district's settings, never
 *     from the email.
 *
 * ── Why the size ceiling is so low ──────────────────────────────────
 *
 * The bytes ride in the same JSON POST as the note, and Vercel refuses a
 * request body over 4.5 MB. Base64 adds a third, so 3 MB of files is what fits
 * with the note. The Email Worker (`services/email-intake/src/payload.ts`)
 * keeps to the same number; a file that did not fit arrives with its name and
 * size but no bytes, and is reported as too large rather than dropped.
 * Getting past this means staging the bytes in object storage instead of
 * sending them through the function — see docs/agenda-email-intake.md §6.
 */
export interface InboundAttachment {
  /** As the sender's mail client named it. */
  filename: string;
  /** The file's size in bytes, as the Worker measured it. */
  size: number;
  /** null when the Worker did not send the bytes — it was over the Worker's budget. */
  content: Buffer | null;
}

export type AttachmentSkipReason =
  | "too_large"
  | "unsupported_type"
  | "invalid_file"
  | "too_many"
  | "not_permitted"
  | "uploads_disabled"
  | "no_storage"
  | "failed"
  /** Only ever seen if the request died between saving the item and finishing
   *  its files: the item's first note is written before they are processed. */
  | "pending";

export type AttachmentOutcome =
  | {
      name: string;
      status: "added";
      attachmentId: string;
      /** A background job has been started to describe and summarize it. Says
       *  nothing about whether it will succeed — only that the sender and the
       *  reviewer should expect a description to appear. */
      ai?: boolean;
    }
  | { name: string; status: "skipped"; reason: AttachmentSkipReason };

/** More than this is a folder dump, not supporting material for one item. */
export const MAX_EMAIL_ATTACHMENTS = 5;

/** Total bytes of files taken from one email. Keep in step with the Worker's
 *  budget in services/email-intake/src/payload.ts — see the header. */
export const MAX_EMAIL_ATTACHMENT_BYTES = 3_000_000;

/** Stored board-only. Flip this to make emailed files inherit their item's
 *  visibility like any other upload — but read the header first. */
export const EMAIL_ATTACHMENTS_BOARD_ONLY = true;

interface AcceptedType {
  mimeType: string;
  /** Whether the bytes look like this kind of file. Cheap signature checks, not
   *  a parser: a disguised file is refused, a damaged real one is not judged. */
  looksLike: (bytes: Buffer) => boolean;
}

const startsWith = (bytes: Buffer, signature: number[]) =>
  bytes.length >= signature.length && signature.every((b, i) => bytes[i] === b);

const PDF: AcceptedType = {
  mimeType: "application/pdf",
  // The spec allows junk before the header, within the first kilobyte.
  looksLike: (b) => b.subarray(0, 1024).includes("%PDF-"),
};
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const ole = (mimeType: string): AcceptedType => ({ mimeType, looksLike: (b) => startsWith(b, OLE) });
const zip = (mimeType: string): AcceptedType => ({ mimeType, looksLike: (b) => startsWith(b, ZIP) });
const JPEG: AcceptedType = { mimeType: "image/jpeg", looksLike: (b) => startsWith(b, [0xff, 0xd8, 0xff]) };

/**
 * The extensions the upload dialog offers (`accept` in FileUpload), and nothing
 * else. `attachments.test.ts` fails if the two lists drift apart.
 */
export const ACCEPTED_TYPES: Record<string, AcceptedType> = {
  pdf: PDF,
  doc: ole("application/msword"),
  docx: zip("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
  xls: ole("application/vnd.ms-excel"),
  xlsx: zip("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  ppt: ole("application/vnd.ms-powerpoint"),
  pptx: zip("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
  png: {
    mimeType: "image/png",
    looksLike: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  jpg: JPEG,
  jpeg: JPEG,
  gif: {
    mimeType: "image/gif",
    looksLike: (b) => /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1")),
  },
};

function extensionOf(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

type Verdict = { ok: true; mimeType: string } | { ok: false; reason: AttachmentSkipReason };

/** One file, on its own merits. The count and total-size limits need the whole
 *  list and are applied in `planAttachments`. */
export function classifyAttachment(attachment: InboundAttachment): Verdict {
  const type = ACCEPTED_TYPES[extensionOf(attachment.filename)];
  if (!type) return { ok: false, reason: "unsupported_type" };
  if (!attachment.content) return { ok: false, reason: "too_large" };
  if (attachment.content.length === 0 || !type.looksLike(attachment.content)) {
    return { ok: false, reason: "invalid_file" };
  }
  return { ok: true, mimeType: type.mimeType };
}

interface AttachmentPlan {
  /** One entry per input, in order. */
  verdicts: Verdict[];
}

/**
 * Decide, for every file, whether it may be stored — before any I/O.
 *
 * Order matters and is the order a person would want the reason in: a file that
 * BoardDrive does not take at all is `unsupported_type` even if it was also too
 * big, because shrinking it would not help. The count and byte limits then
 * apply to what is left, first come first kept, so the first file in the email
 * is the last to be dropped.
 */
export function planAttachments(attachments: InboundAttachment[]): AttachmentPlan {
  let taken = 0;
  let bytes = 0;
  const verdicts = attachments.map((attachment): Verdict => {
    const verdict = classifyAttachment(attachment);
    if (!verdict.ok) return verdict;
    if (taken >= MAX_EMAIL_ATTACHMENTS) return { ok: false, reason: "too_many" };
    const size = attachment.content?.length ?? 0;
    if (bytes + size > MAX_EMAIL_ATTACHMENT_BYTES) return { ok: false, reason: "too_large" };
    taken += 1;
    bytes += size;
    return verdict;
  });
  return { verdicts };
}

/** Why a file was not added, in words a sender can act on. Shared by the item's
 *  board-only note and the confirmation reply so they never disagree. */
export function describeSkip(reason: AttachmentSkipReason): string {
  switch (reason) {
    case "too_large":
      return "too large to take by email (about 3 MB in total)";
    case "unsupported_type":
      return "not a type BoardDrive accepts (PDF, Word, Excel, PowerPoint, PNG, JPG or GIF)";
    case "invalid_file":
      return "it did not look like a valid file of that type";
    case "too_many":
      return `over the limit of ${MAX_EMAIL_ATTACHMENTS} files per email`;
    case "not_permitted":
      return "your account cannot attach files to this item";
    case "uploads_disabled":
      return "file uploads are turned off for this district";
    case "no_storage":
      return "this district has no file storage set up yet";
    case "pending":
      return "it was still being added when this was written — check the item's attachments";
    case "failed":
      return "it could not be saved";
  }
}

/**
 * One line for the audit row: how many files were added and, of the rest, why
 * not. Counts and reasons only — never a name, which a staff member may have
 * taken from the subject of the file.
 */
export function summarizeAttachments(outcomes: AttachmentOutcome[]): string | undefined {
  if (outcomes.length === 0) return undefined;
  const added = outcomes.filter((o) => o.status === "added").length;
  const reasons = new Map<string, number>();
  for (const o of outcomes) {
    if (o.status === "skipped") reasons.set(o.reason, (reasons.get(o.reason) ?? 0) + 1);
  }
  const skipped = [...reasons].map(([reason, n]) => `${n} ${reason}`).join(", ");
  return `attachments: ${added} added${skipped ? `; skipped: ${skipped}` : ""}`;
}
