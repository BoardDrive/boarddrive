/**
 * The board-only note recording where an emailed item came from.
 *
 * Written to `aiSummary`, which the item editor surfaces as "Board Summary" —
 * board-visible, never on the public agenda. It is a convenience, not the
 * record: regenerating item summaries overwrites it, which is why
 * `agenda_intake_messages` holds the durable provenance.
 *
 * Its own module because it is pure string work over values that came off an
 * email, and both of those are reasons to be able to test it without standing
 * up a database or an AI barrel.
 */
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { describeSkip, type AttachmentOutcome } from "./attachment-rules";
import { escapeHtml } from "@/lib/html-escape";

/**
 * School board business runs on local dates, and a meeting must not vanish
 * from "upcoming" because UTC has already rolled over. Same timezone and the
 * same reasoning as `getDashboardMeetings` in `src/lib/db/queries.ts`.
 */
export const DISTRICT_TIMEZONE = "America/Chicago";

/** At most this many filenames are listed before the note says "and N more". */
const MAX_LISTED_ATTACHMENTS = 10;

/** The sender's own note, capped. Longer than this is a forwarded thread. */
const MAX_QUOTED_NOTE = 500;

export interface ProvenanceInput {
  senderEmail: string;
  senderName?: string | null;
  /** The note as sent, quoted history already trimmed. */
  body: string;
  /**
   * What became of each file the email carried. A file that was not stored is
   * named here with the reason — that is what stops a supporting document going
   * unnoticed: the person reviewing the draft can see that a budget spreadsheet
   * was meant to come with it and go ask for it, instead of approving an item
   * whose backup nobody knew existed.
   */
  attachments?: AttachmentOutcome[];
}

function attachmentLines(outcomes: AttachmentOutcome[]): string {
  const added = outcomes.filter((o) => o.status === "added").length;
  const skipped = outcomes.flatMap((o) => (o.status === "skipped" ? [o] : []));

  // Added files are named by the Attachments list itself, where the filename
  // has been scrubbed of personal information; repeating the sender's original
  // name here would put it back.
  const withAi = outcomes.some((o) => o.status === "added" && o.ai);
  const addedLine =
    added > 0
      ? `<p><em>${added === 1 ? "A file came" : `${added} files came`} with that email and ` +
        `${added === 1 ? "is" : "are"} under Attachments — board-only until someone makes ` +
        `${added === 1 ? "it" : "them"} public.` +
        // Said here, not only in the reply: whoever reviews the item should know
        // that a description they are about to read was written by a model.
        (withAi
          ? " A description and summary are being written by AI from the text, with personal information removed, and will appear on the attachment shortly."
          : "") +
        `</em></p>`
      : "";

  if (skipped.length === 0) return addedLine;
  const shown = skipped
    .slice(0, MAX_LISTED_ATTACHMENTS)
    .map((o) => `${escapeHtml(o.name)} (${escapeHtml(describeSkip(o.reason))})`);
  const extra = skipped.length - shown.length;
  const list = extra > 0 ? `${shown.join("; ")}; and ${extra} more` : shown.join("; ");
  // Says "not attached here" plainly: the reviewer's next question is whether
  // they are looking at everything, and the honest answer is no.
  return (
    addedLine +
    `<p><em>Files came with that email that are NOT attached here — ` +
    `ask the sender to upload them:</em> ${list}</p>`
  );
}

export function buildProvenanceNote(input: ProvenanceInput, receivedAt: Date): string {
  const who = input.senderName?.trim()
    ? `${input.senderName.trim()} <${input.senderEmail}>`
    : input.senderEmail;
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: DISTRICT_TIMEZONE,
    dateStyle: "long",
    timeStyle: "short",
  }).format(receivedAt);
  const note = input.body.trim().slice(0, MAX_QUOTED_NOTE);
  return sanitizeRichTextForStorage(
    `<p><em>Added by email from ${escapeHtml(who)} on ${when}. Draft — not yet reviewed.</em></p>` +
      (note ? `<p><em>Their note:</em> “${escapeHtml(note)}”</p>` : "") +
      attachmentLines(input.attachments ?? [])
  );
}
