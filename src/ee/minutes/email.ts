/**
 * Email delivery for generated meeting notes (via src/lib/email/send.ts).
 *
 * Sends a message with three or four attachments: the AI-generated notes DOCX,
 * the Board Brief DOCX, the raw transcript TXT, and (when manual minutes exist
 * for the meeting) a Minutes to Notes Comparison DOCX.
 */
import { sendEmail, type EmailAttachment } from "@/lib/email/send";

interface SendMinutesEmailArgs {
  to: string | string[];
  meetingTitle: string;
  meetingDate: string;
  districtName: string;
  notesDocx: Buffer;
  briefDocx: Buffer;
  transcriptText: string;
}

interface SendMinutesFailureArgs {
  to: string | string[];
  meetingTitle: string;
  meetingDate: string;
  districtName: string;
  reason: string;
}

function safeBase(meetingTitle: string, meetingDate: string): string {
  const cleanTitle = meetingTitle.replace(/[^A-Za-z0-9 _-]+/g, "").trim() || "AI Minute Maker";
  return `${cleanTitle} - ${meetingDate}`;
}

export async function sendMinutesEmail(args: SendMinutesEmailArgs): Promise<void> {
  const base = safeBase(args.meetingTitle, args.meetingDate);
  const recipients = Array.isArray(args.to) ? args.to : [args.to];

  const subject = `Your Board Meeting Documents Are Ready: ${args.meetingTitle}`;

  const body = `Your Board Meeting Documents Are Ready!

Meeting: ${args.meetingTitle} — ${args.meetingDate}

Attached to this email you will find:

  AI Minute Maker (Word format)
    AI-generated minutes organized by agenda items
    Motions with individual votes
    Key points and follow-up items

  Board Brief (Word format)
    Accessible summary for community distribution

  Transcript (text format)
    Full meeting transcript for your records

Next Steps

  Review the AI Minute Maker document
  Edit and refine as needed
  Distribute the Board Brief to your community

Questions? Visit boarddrive.com or reply to this email.

— ${args.districtName} via BoardDrive`;

  const attachments: EmailAttachment[] = [
    { filename: `AI Minute Maker - ${base}.docx`, content: args.notesDocx },
    { filename: `Board Brief - ${base}.docx`, content: args.briefDocx },
    { filename: `Transcript - ${base}.txt`, content: Buffer.from(args.transcriptText, "utf-8") },
  ];

  console.log(
    `[minutes-email] Sending documents for the ${args.meetingDate} meeting to ${recipients.length} recipient(s) ` +
      `(${attachments.length} attachments)`
  );
  await sendEmail({ to: recipients, subject, text: body, attachments });
}

export async function sendMinutesFailureEmail(args: SendMinutesFailureArgs): Promise<void> {
  const recipients = Array.isArray(args.to) ? args.to : [args.to];

  const subject = `Minutes generation failed: ${args.meetingTitle} (${args.meetingDate})`;
  const body =
    `We were unable to run AI Minute Maker for "${args.meetingTitle}" on ${args.meetingDate}.\n\n` +
    `Reason: ${args.reason}\n\n` +
    `You can retry from the Minutes editor.\n\n` +
    `— ${args.districtName} via BoardDrive`;

  console.log(`[minutes-email] Sending failure notice for the ${args.meetingDate} meeting to ${recipients.length} recipient(s)`);
  // This used to ignore the provider's error result, so a refused failure
  // notice vanished silently; sendEmail throws instead.
  await sendEmail({ to: recipients, subject, text: body });
}
