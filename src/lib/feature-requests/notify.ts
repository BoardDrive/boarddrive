/**
 * Email a feature request taken on a phone call (src/ee/voice/feature-request.ts)
 * to the operator, with a copy to the superuser who made it.
 *
 * The email is the only record: nothing about the request is stored. Two
 * separate sends rather than one with two recipients, so neither party sees
 * the other's address in `To` and each copy's Reply-To points at the other
 * side — the operator replies to the requester, the requester's correction
 * comes back to the operator.
 *
 * Never throws. The operator email decides success; a failed copy to the
 * requester is logged and reported, but the request still counts as sent.
 */
import { getEmailConfig, sendEmail, type OutgoingEmail } from "@/lib/email/send";
import { platformAdminEmail } from "@/lib/platform-admin";
import { escapeHtml } from "@/lib/html-escape";

export const FEATURE_REQUEST_URGENCIES = ["low", "medium", "high"] as const;
export type FeatureRequestUrgency = (typeof FEATURE_REQUEST_URGENCIES)[number];

export interface FeatureRequest {
  title: string;
  problem: string;
  workaround: string;
  desiredOutcome: string;
  whoIsAffected: string;
  frequency: string;
  urgency: FeatureRequestUrgency | null;
  deadline: string;
  quotes: string[];
}

interface FeatureRequestSubmitter {
  name: string | null;
  /** Null when the user row has none: the operator still gets the request, with no copy. */
  email: string | null;
  role: string;
  districtName: string;
  districtSlug: string;
  /** When the call took place, for the email body. */
  date: Date;
}

function requestBody(request: FeatureRequest): string {
  const rows: [string, string][] = [
    ["What they're trying to do", request.problem],
    ["How they handle it today", request.workaround],
    ["What would solve it", request.desiredOutcome],
    ["Who is affected", request.whoIsAffected],
    ["How often", request.frequency],
    ["Urgency", request.urgency ?? ""],
    ["Deadline", request.deadline],
  ];
  const fields = rows
    .filter(([, value]) => value)
    .map(([label, value]) => `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</li>`)
    .join("");
  const quotes = request.quotes.length
    ? `<p><strong>In their words</strong> <em>(as captured by the voice assistant, not a recording)</em>:</p>` +
      `<ul>${request.quotes.map((q) => `<li>&ldquo;${escapeHtml(q)}&rdquo;</li>`).join("")}</ul>`
    : "";
  return `<ul>${fields}</ul>${quotes}`;
}

/** The two messages, built without sending — kept pure for tests. */
export function buildFeatureRequestEmails(
  request: FeatureRequest,
  submitter: FeatureRequestSubmitter,
  operatorEmail: string
): { operator: OutgoingEmail; submitter: OutgoingEmail | null } {
  const address = submitter.email ?? "no email address on file";
  const who = submitter.name ? `${submitter.name} (${address})` : address;
  const district = submitter.districtName || submitter.districtSlug;
  const when = submitter.date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const body = requestBody(request);
  // The title came from a model; a line break in a subject is a header.
  const title = request.title.replace(/[\r\n]+/g, " ").trim();
  return {
    operator: {
      to: operatorEmail,
      ...(submitter.email ? { replyTo: submitter.email } : {}),
      subject: `Feature request: ${title} — ${district.replace(/[\r\n]+/g, " ")}`,
      html:
        `<p><strong>${escapeHtml(who)}</strong>, ${escapeHtml(submitter.role.toLowerCase())} at ` +
        `${escapeHtml(district)} (${escapeHtml(submitter.districtSlug)}), requested a feature by phone on ${escapeHtml(when)}.</p>` +
        `<h3>${escapeHtml(request.title)}</h3>` +
        body +
        (submitter.email ? `<p>Reply to this email to reach them.</p>` : ""),
    },
    submitter: submitter.email ? {
      to: submitter.email,
      replyTo: operatorEmail,
      subject: `Your feature request: ${title}`,
      html:
        `<p>Here is the feature request you gave us by phone on ${escapeHtml(when)}. ` +
        `Reply to this email to correct or add anything.</p>` +
        `<h3>${escapeHtml(request.title)}</h3>` +
        body +
        `<p>Thank you — the BoardDrive team reads every request.</p>`,
    } : null,
  };
}

export async function sendFeatureRequestEmails(
  request: FeatureRequest,
  submitter: FeatureRequestSubmitter
): Promise<{ operatorSent: boolean; submitterSent: boolean }> {
  const failed = { operatorSent: false, submitterSent: false };
  try {
    const config = await getEmailConfig();
    const operatorEmail = platformAdminEmail();
    if (!config || !operatorEmail) {
      console.error("[feature-requests] not sent: email or PLATFORM_ADMIN_EMAIL unconfigured");
      return failed;
    }
    const messages = buildFeatureRequestEmails(request, submitter, operatorEmail);
    try {
      await sendEmail(messages.operator, config);
    } catch (err) {
      console.error("[feature-requests] operator email failed:", err);
      return failed;
    }
    if (!messages.submitter) return { operatorSent: true, submitterSent: false };
    try {
      await sendEmail(messages.submitter, config);
      return { operatorSent: true, submitterSent: true };
    } catch (err) {
      console.error("[feature-requests] copy to requester failed:", err);
      return { operatorSent: true, submitterSent: false };
    }
  } catch (err) {
    console.error("[feature-requests] failed:", err);
    return failed;
  }
}
