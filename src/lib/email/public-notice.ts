/**
 * "The agenda opens to the public at …" — the email a superuser sends the
 * district's press list (newspapers) from the meeting's Tools menu once the
 * agenda is published. It carries a link to the public agenda and the moment
 * that link starts working. Nothing is attached and nothing is behind a login:
 * every recipient is outside the district.
 *
 * The link is the public meeting page, `/{slug}/meetings/{id}`. Before the
 * release moment an anonymous visitor gets a 404 there (the publish-delay
 * embargo, see `meetingAccessDenied`), which the email says up front so a
 * reporter who clicks early is not left guessing.
 *
 * Pure: the route decides whether and when; this only renders.
 */
import type { OutgoingEmail } from "./send";
import { escapeHtml } from "@/lib/html-escape";

export const MAX_PRESS_NAME_LENGTH = 200;
/** Cap on the press list, so one send is a bounded fan-out. */
export const MAX_PUBLIC_NOTICE_RECIPIENTS = 50;
const MAX_EMAIL_LENGTH = 320;

// Deliberately loose: one @, something on each side, a dot in the domain, no
// whitespace. The mail provider is the real validator; this only catches typos
// and a pasted name.
const EMAIL_SHAPE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/;

/** Lower-cased, trimmed address, or null when it is not an email address. */
export function normalizePressEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return null;
  return EMAIL_SHAPE.test(email) ? email : null;
}

/** The public agenda page — what the email links to. */
export function publicNoticeAgendaUrl(
  baseUrl: string,
  tenantSlug: string | null | undefined,
  meetingId: string
): string {
  const slug = tenantSlug?.trim();
  return slug ? `${baseUrl}/${slug}/meetings/${meetingId}` : `${baseUrl}/meetings/${meetingId}`;
}

function formatMeetingDate(date: string): string {
  const d = new Date(date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** "Friday, October 9, 2026 at 7:00 PM CDT" — in the district's own zone. */
export function formatReleaseMoment(releaseAt: Date, timeZone: string): string {
  return releaseAt.toLocaleString("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).replace(/,\s(\d{1,2}:\d{2})/, " at $1");
}

interface PublicNoticeArgs {
  to: string;
  districtName: string;
  meetingTitle: string;
  /** YYYY-MM-DD */
  meetingDate: string;
  meetingTime?: string | null;
  meetingLocation?: string | null;
  meetingId: string;
  /** e.g. https://app.example.com — no trailing slash. */
  baseUrl: string;
  tenantSlug?: string | null;
  /** When the public can first open the agenda; null when it already can. */
  releaseAt: Date | null;
  /** The district's IANA zone, for printing `releaseAt`. */
  timeZone: string;
  /** Now, passed in so "already open" is decided once, by the caller's clock. */
  now: Date;
  /** Optional note from the sender, shown above the link. */
  message?: string | null;
}

export function publicNoticeEmail(args: PublicNoticeArgs): OutgoingEmail {
  const district = args.districtName.trim() || "BoardDrive";
  const dateLabel = formatMeetingDate(args.meetingDate);
  const when = [dateLabel, args.meetingTime?.trim()].filter(Boolean).join(" at ");
  const where = args.meetingLocation?.trim() || null;
  const message = args.message?.trim() || null;
  const url = publicNoticeAgendaUrl(args.baseUrl, args.tenantSlug, args.meetingId);

  const opensLater = args.releaseAt !== null && args.releaseAt.getTime() > args.now.getTime();
  const releaseLabel = opensLater ? formatReleaseMoment(args.releaseAt!, args.timeZone) : null;

  const subject = opensLater
    ? `Agenda for ${args.meetingTitle} (${dateLabel}) opens to the public ${releaseLabel}`
    : `Agenda available: ${args.meetingTitle} (${dateLabel})`;
  const leadText = opensLater
    ? `The agenda for ${args.meetingTitle} will be available to the public on ${releaseLabel}.`
    : `The agenda for ${args.meetingTitle} is now available to the public.`;
  const leadHtml = opensLater
    ? `The agenda for <strong>${escapeHtml(args.meetingTitle)}</strong> will be available to the public on <strong>${escapeHtml(releaseLabel!)}</strong>.`
    : `The agenda for <strong>${escapeHtml(args.meetingTitle)}</strong> is now available to the public.`;
  const linkNote = opensLater
    ? "The link below starts working at that time. Before then it will not open."
    : null;

  const text = [
    leadText,
    "",
    `Meeting: ${when}`,
    ...(where ? [`Where: ${where}`] : []),
    "",
    ...(message ? [message, ""] : []),
    `View the agenda: ${url}`,
    ...(linkNote ? ["", linkNote] : []),
    "",
    `— ${district} via BoardDrive`,
  ].join("\n");

  const html = `
<div style="font-family:Helvetica,Arial,sans-serif;color:#111827;max-width:560px;margin:0 auto;">
  <p>${leadHtml}</p>
  <p style="margin:0;"><strong>Meeting:</strong> ${escapeHtml(when)}</p>
  ${where ? `<p style="margin:0;"><strong>Where:</strong> ${escapeHtml(where)}</p>` : ""}
  ${message ? `<p style="white-space:pre-line;margin-top:16px;">${escapeHtml(message)}</p>` : ""}
  <p style="margin:24px 0 8px;">
    <a href="${escapeHtml(url)}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">View the agenda</a>
  </p>
  ${linkNote ? `<p style="color:#6b7280;font-size:13px;margin-top:0;">${escapeHtml(linkNote)}</p>` : ""}
  <p style="color:#6b7280;font-size:14px;">— ${escapeHtml(district)} via BoardDrive</p>
</div>`;

  return { to: args.to, subject, text, html };
}
