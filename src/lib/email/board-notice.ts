/**
 * "The agenda is ready" — the email a superuser sends the board from the
 * meeting's Tools menu once it is in review or published. It says which.
 *
 * Every link after sign-in is a dashboard deep link
 * (`/{slug}/dashboard?meeting=<id>&open=<action>`), not a direct API URL. The
 * PDF and audio routes answer an unauthenticated click with a bare 401, while
 * the proxy sends a cold /{slug}/dashboard request to that district's login
 * door with the query string kept in the callback — so the member signs in and
 * lands where the thing they clicked opens. DashboardClient reads `open` and
 * performs it (see BOARD_NOTICE_ACTIONS there).
 *
 * Pure: the route decides which links a recipient gets; this only renders.
 */
import type { OutgoingEmail } from "./send";
import { escapeHtml } from "@/lib/html-escape";

export const BOARD_NOTICE_ACTIONS = ["agenda", "summary", "podcast", "call"] as const;
export type BoardNoticeAction = (typeof BOARD_NOTICE_ACTIONS)[number];

/** The PDFs that can ride on the email. */
export const BOARD_NOTICE_DOCUMENTS = ["agenda", "summary"] as const;
export type BoardNoticeDocument = (typeof BOARD_NOTICE_DOCUMENTS)[number];

/**
 * Which agenda the email carries — attached, or behind its "Print the agenda"
 * link. `public` is the posted agenda, the one that is safe to forward;
 * `board-open` is the board agenda with closed session reduced to its
 * public-notice titles; `board-full` is exactly what the board sees in the app.
 */
export const BOARD_NOTICE_AGENDAS = ["public", "board-open", "board-full"] as const;
export type BoardNoticeAgenda = (typeof BOARD_NOTICE_AGENDAS)[number];

export function isBoardNoticeAgenda(value: unknown): value is BoardNoticeAgenda {
  return (BOARD_NOTICE_AGENDAS as readonly unknown[]).includes(value);
}

/** Which version of the AI summary rides with an agenda choice: closed session
 *  only alongside the full board agenda, so one choice never attaches closed
 *  session by the side door. */
export function summaryVersionFor(agenda: BoardNoticeAgenda): "full" | "open" {
  return agenda === "board-full" ? "full" : "open";
}

export function isBoardNoticeAction(value: unknown): value is BoardNoticeAction {
  return (BOARD_NOTICE_ACTIONS as readonly unknown[]).includes(value);
}

const ACTION_LABELS: Record<BoardNoticeAction, { label: string; hint: string }> = {
  agenda: { label: "Print the agenda", hint: "The board agenda as a PDF" },
  summary: { label: "Print the AI summary", hint: "Plain-language summaries of each item" },
  podcast: { label: "Listen to the Podcast Briefing", hint: "An audio recap of the agenda" },
  call: { label: "Request a Phone Briefing", hint: "An AI assistant phones you to walk through the agenda" },
};

interface BoardNoticeArgs {
  to: string;
  recipientName?: string | null;
  districtName: string;
  meetingTitle: string;
  /** YYYY-MM-DD */
  meetingDate: string;
  meetingTime?: string | null;
  meetingLocation?: string | null;
  meetingId: string;
  /** Where the agenda stands. The email says which: a REVIEW agenda is a
   *  draft shared early with the board and may still change. */
  meetingStatus: "REVIEW" | "PUBLISHED";
  /** e.g. https://app.example.com — no trailing slash. */
  baseUrl: string;
  tenantSlug?: string | null;
  /** Which action links this recipient gets, in display order. */
  actions: BoardNoticeAction[];
  /** Optional note from the sender, shown above the links. */
  message?: string | null;
  /** Which agenda: names the attachment and picks what the agenda link opens.
   *  Absent is the board agenda, the link's behaviour before there was a
   *  choice. */
  agenda?: BoardNoticeAgenda;
  /** Which PDFs are attached — the route attaches them; this only tells the
   *  reader. Absent or empty says nothing. */
  attached?: BoardNoticeDocument[] | null;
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

/** The district login page. */
export function boardNoticeLoginUrl(baseUrl: string, tenantSlug?: string | null): string {
  const slug = tenantSlug?.trim();
  return slug ? `${baseUrl}/${slug}/login` : `${baseUrl}/login`;
}

/** A dashboard deep link that performs `action` on arrival. `publicAgenda`
 *  makes the agenda link open the posted agenda rather than the board one. */
export function boardNoticeActionUrl(
  baseUrl: string,
  tenantSlug: string | null | undefined,
  meetingId: string,
  action: BoardNoticeAction,
  { publicAgenda = false }: { publicAgenda?: boolean } = {}
): string {
  const slug = tenantSlug?.trim();
  const url = new URL(slug ? `${baseUrl}/${slug}/dashboard` : `${baseUrl}/dashboard`);
  url.searchParams.set("meeting", meetingId);
  url.searchParams.set("open", action);
  if (action === "agenda" && publicAgenda) url.searchParams.set("version", "public");
  return url.toString();
}

/**
 * The attachment's filename: what it is first, then which meeting.
 *
 * Mail clients truncate long attachment names from the right, so the document
 * type (and, for the reduced copy, "Open-Session") leads and the date and title
 * trail off instead: "Board-Agenda-Open-Session-2026-10-12-Regular-Meeting.pdf"
 * still reads as an open-session agenda at twenty characters. The public
 * agenda is plain "Agenda", as it is everywhere else. Emailed copies only: the
 * download route and the Drive archive keep `agendaPdfFileName`.
 */
export function boardNoticeFileName(
  doc: BoardNoticeDocument,
  meeting: { date: string; title: string },
  agenda: BoardNoticeAgenda
): string {
  const slug =
    meeting.title
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "Meeting";
  const kind = doc === "summary" ? "Summary" : agenda === "public" ? "Agenda" : "Board-Agenda";
  const reduced = doc === "summary" ? summaryVersionFor(agenda) === "open" : agenda === "board-open";
  return `${kind}${reduced ? "-Open-Session" : ""}-${meeting.date}-${slug}.pdf`;
}

function describeAttached(
  docs: readonly BoardNoticeDocument[],
  agenda: BoardNoticeAgenda
): string | null {
  if (docs.length === 0) return null;
  const both = docs.includes("agenda") && docs.includes("summary");
  const agendaName = agenda === "public" ? "public agenda" : "board agenda";
  const names = both
    ? `The ${agendaName} and AI summary are`
    : docs[0] === "agenda"
      ? `The ${agendaName} is`
      : "The AI summary is";
  const files = both ? "PDFs" : "a PDF";
  // The posted agenda on its own needs no caveat: it is already public.
  if (agenda === "public" && !docs.includes("summary")) {
    return `${names} attached as ${files}.`;
  }
  if (agenda !== "board-full") {
    return `${names} attached as ${files}, open session only. The full ${
      both ? "versions" : "version"
    }, with closed session, ${both ? "are" : "is"} in the app.`;
  }
  // Only the agenda carries staff Private notes; the summary is AI-written.
  const contents = docs.includes("agenda")
    ? "closed-session items and staff notes"
    : "closed-session items";
  return `${names} attached as ${files}. ${both ? "They include" : "It includes"} ${contents}, so please don't forward ${
    both ? "them" : "it"
  }.`;
}

export function boardNoticeEmail(args: BoardNoticeArgs): OutgoingEmail {
  const district = args.districtName.trim() || "BoardDrive";
  const when = [formatMeetingDate(args.meetingDate), args.meetingTime?.trim()]
    .filter(Boolean)
    .join(" at ");
  const where = args.meetingLocation?.trim() || null;
  const greeting = args.recipientName?.trim() ? `Hi ${args.recipientName.trim()},` : "Hello,";
  const message = args.message?.trim() || null;
  const loginUrl = boardNoticeLoginUrl(args.baseUrl, args.tenantSlug);
  // A document that rides on the email is not also linked: the PDF is the
  // thing, and a "Print the agenda" button beside an attached agenda reads as a
  // second copy. Sign-in, the podcast and the review call are never attached,
  // so they keep their links.
  const agenda = args.agenda ?? "board-full";
  const publicAgenda = agenda === "public";
  const attachedDocs: readonly BoardNoticeDocument[] = args.attached ?? [];
  const links = args.actions
    .filter((action) => !(attachedDocs as readonly string[]).includes(action))
    .map((action) => ({
      ...ACTION_LABELS[action],
      ...(action === "agenda" && publicAgenda ? { hint: "The public agenda as a PDF" } : {}),
      url: boardNoticeActionUrl(args.baseUrl, args.tenantSlug, args.meetingId, action, {
        publicAgenda,
      }),
    }));

  const isReview = args.meetingStatus === "REVIEW";
  const dateLabel = formatMeetingDate(args.meetingDate);
  const subject = isReview
    ? `Agenda ready for board review: ${args.meetingTitle} (${dateLabel})`
    : `Agenda published: ${args.meetingTitle} (${dateLabel})`;
  // Said plainly so a reader forwarding the email knows what goes with it.
  const attachedNote = describeAttached(attachedDocs, agenda);
  const leadText = isReview
    ? `The draft agenda for ${args.meetingTitle} is ready for board review. It has not been published yet, so it may still change before it is posted.`
    : `The agenda for ${args.meetingTitle} has been published and is ready for you to review.`;
  const leadHtml = isReview
    ? `The draft agenda for <strong>${escapeHtml(args.meetingTitle)}</strong> is ready for board review. It has not been published yet, so it may still change before it is posted.`
    : `The agenda for <strong>${escapeHtml(args.meetingTitle)}</strong> has been published and is ready for you to review.`;
  const text = [
    greeting,
    "",
    leadText,
    "",
    `When: ${when}`,
    ...(where ? [`Where: ${where}`] : []),
    "",
    ...(message ? [message, ""] : []),
    ...(attachedNote ? [attachedNote, ""] : []),
    `Sign in: ${loginUrl}`,
    "",
    ...(links.length > 0
      ? [
          ...links.map((l) => `${l.label}: ${l.url}`),
          "",
          "Each link asks you to sign in first if you aren't already.",
          "",
        ]
      : []),
    `— ${district} via BoardDrive`,
  ].join("\n");

  const linkRows = links
    .map(
      (l) => `
      <tr>
        <td style="padding:6px 0;">
          <a href="${escapeHtml(l.url)}" style="display:block;padding:12px 16px;border:1px solid #d1d5db;border-radius:8px;color:#1e3a8a;text-decoration:none;">
            <strong style="font-size:15px;">${escapeHtml(l.label)}</strong><br/>
            <span style="font-size:13px;color:#6b7280;">${escapeHtml(l.hint)}</span>
          </a>
        </td>
      </tr>`
    )
    .join("");

  const html = `
<div style="font-family:Helvetica,Arial,sans-serif;color:#111827;max-width:560px;margin:0 auto;">
  <p>${escapeHtml(greeting)}</p>
  <p>${leadHtml}</p>
  <p style="margin:0;">${escapeHtml(when)}</p>
  ${where ? `<p style="margin:0;">${escapeHtml(where)}</p>` : ""}
  ${message ? `<p style="white-space:pre-line;margin-top:16px;">${escapeHtml(message)}</p>` : ""}
  ${attachedNote ? `<p style="margin-top:16px;">${escapeHtml(attachedNote)}</p>` : ""}
  <p style="margin:24px 0;">
    <a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold;">Sign in</a>
  </p>
  ${links.length > 0 ? `<table width="100%" cellpadding="0" cellspacing="0" border="0">${linkRows}
  </table>
  <p style="color:#6b7280;font-size:13px;">Each link asks you to sign in first if you aren't already.</p>` : ""}
  <p style="color:#6b7280;font-size:14px;">— ${escapeHtml(district)} via BoardDrive</p>
</div>`;

  return { to: args.to, subject, text, html };
}
