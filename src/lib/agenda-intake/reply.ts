/**
 * What the sender gets back.
 *
 * A reply is not a nicety here, it is half the security model. The intake
 * address accepts mail from anyone who can forge a `From:` header, and the one
 * thing a forger cannot do is stop the real person from being told. A
 * superintendent who receives "your item was added" for an item they never
 * emailed knows immediately, and the item is still a draft when they find out.
 *
 * It is also the only feedback loop this feature has. Someone standing in a
 * hallway with a phone gets no UI, no validation, and no error page — if the
 * note could not be read, or landed in a different section than they named,
 * this message is the only place they will learn it.
 *
 * Sends through `sendEmail()` like every other outbound message, so it follows
 * whichever provider the platform has selected (`emailProvider`) and needs no
 * credentials of its own. Failure is logged and swallowed: the item is already
 * saved, and a bounced confirmation is not a reason to report failure for work
 * that succeeded.
 */
import { sendEmail } from "@/lib/email/send";
import { describeSkip, type AttachmentOutcome } from "./attachment-rules";
import type { IntakeOutcome } from "./intake";

export interface IntakeReplyContext {
  to: string;
  districtName: string;
  /** Tenant slug, for the link back into the app. Null in single-tenant. */
  tenantSlug: string | null;
  outcome: IntakeOutcome;
}

function itemUrl(context: IntakeReplyContext): string | null {
  const base = process.env.AUTH_URL?.replace(/\/$/, "");
  if (!base || context.outcome.status !== "created") return null;
  const prefix = context.tenantSlug ? `/${context.tenantSlug}` : "";
  const { meetingId, itemId } = context.outcome;
  return `${base}${prefix}/meetings/${meetingId}/items/${itemId}`;
}

/**
 * A file name goes into a plain-text message, so a line break in one must not be
 * able to start a line of its own — a sender's mail client chose that name.
 */
function plainName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

/**
 * What became of the files, said plainly and early: it is the one thing in this
 * message that may need the sender to do something. A confirmation that reads as
 * "done" while a budget spreadsheet quietly went nowhere is worse than no
 * confirmation at all — and one that says the file is attached without saying
 * nobody outside the board can see it yet would send it to a public agenda on a
 * wrong assumption.
 */
function attachmentLines(outcomes: AttachmentOutcome[]): string[] {
  const added = outcomes.filter((o) => o.status === "added");
  const skipped = outcomes.flatMap((o) => (o.status === "skipped" ? [o] : []));
  const lines: string[] = [];

  if (added.length > 0) {
    const one = added.length === 1;
    lines.push(
      "",
      `${one ? "The file" : `${added.length} files`} you attached ${one ? "was" : "were"} added to the item. ` +
        `${one ? "It is" : "They are"} BOARD-ONLY for now: someone needs to open the item and make ` +
        `${one ? "it" : "them"} public before ${one ? "it appears" : "they appear"} on the posted agenda.`,
      ...added.map((o) => `  • ${plainName(o.name)}`)
    );
    // Told plainly: their file's text is going to an AI vendor, and they did not
    // choose that — their district did. Nothing in the message can turn it on.
    if (added.some((o) => o.ai)) {
      lines.push(
        "",
        "Your district allows AI to read attached files, so a description and a summary of " +
          `${one ? "it" : "each one"} — written from the text with personal information removed — ` +
          "will appear on the item shortly."
      );
    }
  }
  if (skipped.length > 0) {
    lines.push(
      "",
      `${skipped.length === 1 ? "One file was" : `${skipped.length} files were`} NOT added:`,
      ...skipped.map((o) => `  • ${plainName(o.name)} — ${describeSkip(o.reason)}`),
      "",
      "Open the item and upload anything the board needs to see."
    );
  }
  return lines;
}

function formatMeetingDate(date: string): string {
  // DB dates are "YYYY-MM-DD"; the T00:00:00 keeps them off the previous day.
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

interface ReplyBody {
  subject: string;
  text: string;
}

/** The message body for each outcome. Exported for tests — no I/O. */
export function buildIntakeReply(context: IntakeReplyContext): ReplyBody | null {
  const { outcome, districtName } = context;

  if (outcome.status === "created") {
    const link = itemUrl(context);
    const placement = outcome.usedFallbackSection
      ? `We could not tell which section you meant, so it is in "${outcome.sectionTitle}" for now — move it wherever it belongs.`
      : `It is in "${outcome.sectionTitle}".`;
    const attachments = attachmentLines(outcome.attachments);
    // Only when a meeting was NAMED and could not be placed. A note that named
    // none goes on the soonest meeting as a matter of course, and saying "we
    // could not tell" there would read as a failure that did not happen.
    const meetingNote = outcome.usedFallbackMeeting
      ? `We could not tell which meeting you meant, so it went on the next open one. If you meant a different meeting, move it.`
      : null;

    return {
      subject: `Added to the agenda: ${outcome.itemTitle}`,
      text: [
        `"${outcome.itemTitle}" was added to the ${formatMeetingDate(outcome.meetingDate)} agenda (${outcome.meetingTitle}).`,
        "",
        meetingNote ? `\n${meetingNote}` : "",
        placement,
        ...attachments,
        "",
        "It is saved as a DRAFT item with a note recording that you sent it in by email. Nobody outside the district can see it, and it will not appear on the posted agenda until someone publishes it.",
        link ? `\nReview or edit it here:\n${link}` : "",
        "",
        `— ${districtName} via BoardDrive`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (outcome.status === "rejected") {
    return {
      subject: "We could not add that to the agenda",
      text: [
        "Your email reached the agenda inbox, but nothing was added.",
        "",
        outcome.message,
        "",
        "Nothing was changed. Add the item directly in BoardDrive, or reply to whoever set this address up for you.",
        "",
        `— ${districtName} via BoardDrive`,
      ].join("\n"),
    };
  }

  if (outcome.status === "failed") {
    return {
      subject: "We could not add that to the agenda",
      text: [
        outcome.message,
        "",
        "Nothing was added, and re-sending the same email will not retry it. Please add the item directly in BoardDrive.",
        "",
        `— ${districtName} via BoardDrive`,
      ].join("\n"),
    };
  }

  // A duplicate is a webhook retry of a message already answered. Replying
  // again would send a second confirmation for one email — and, on a retry
  // storm, one per delivery.
  return null;
}

export async function sendIntakeReply(context: IntakeReplyContext): Promise<void> {
  const body = buildIntakeReply(context);
  if (!body) return;

  try {
    await sendEmail({
      to: context.to,
      subject: body.subject,
      text: body.text,
      // Marks this as an automatic reply so the receiving side does not answer
      // it with a vacation responder — the other half of the loop guard in
      // payload.ts, which refuses to act on messages carrying this header.
      headers: { "Auto-Submitted": "auto-replied" },
    });
  } catch (err) {
    console.error("[agenda-intake] reply failed to send:", err);
  }
}
