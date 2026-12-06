import { NextRequest, NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { boardAudioWindowOpen, canCallAboutMeeting } from "@/lib/permissions";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, users } from "@/lib/db/schema";
import { featureEnabled } from "@/lib/features-server";
import { featureEnabledForUser } from "@/lib/feature-allowlist";
import { getTenantSetting } from "@/lib/settings";
import { getTenantContext } from "@/lib/tenant";
import { getEmailConfig, sendEmail, type EmailAttachment } from "@/lib/email/send";
import {
  getReviewPreviewAudience,
  meetingHiddenFromViewer,
  meetingWithRelations,
} from "@/lib/db/queries";
import {
  BOARD_NOTICE_DOCUMENTS,
  boardNoticeEmail,
  boardNoticeFileName,
  isBoardNoticeAgenda,
  summaryVersionFor,
  type BoardNoticeAction,
  type BoardNoticeAgenda,
  type BoardNoticeDocument,
} from "@/lib/email/board-notice";
import { buildAgendaModel, openSessionOnly } from "@/lib/pdf/agenda-model";
import { createBasicPublicAgenda } from "@/lib/pdf/toc-generator";
import { buildSummarySections } from "@/lib/pdf/summary-model";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { createBasicBoardAgenda, generateSummaryPdf } from "@/ee";
import { loadBoardPrepStatus, type BoardPrepStatus } from "@/lib/board-prep";
import { driveFileIsLive } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";

// GET  /api/meetings/[id]/notify-board — who would be emailed, and which links
//      the email would carry right now (SUPERUSER)
// POST /api/meetings/[id]/notify-board — send it. Body: { userIds: string[],
//      message?: string, include?: { summary?: boolean, podcast?: boolean, call?: boolean },
//      agenda?: "public" | "board-open" | "board-full",
//      attach?: { documents: ("agenda" | "summary")[] } }
//      (SUPERUSER)
//
// `agenda` is which agenda the email carries, attached or linked. "public" is
// the posted agenda (`createBasicPublicAgenda`, as /agenda-pdf serves the
// public). "board-full" is exactly what a board member downloads in the app —
// closed session and staff Private notes included. "board-open" is the board
// agenda through `openSessionOnly()`. An attached AI summary follows it
// (`summaryVersionFor`): closed session only beside the full board agenda.
// The sender picks, per send: an attachment leaves the app's access checks
// behind (forwarding, personal inboxes, records requests), which is a judgment
// about this agenda, not a district-wide setting. Absent means "public", so no
// caller attaches closed session by omission. The summary is attachable only
// when its link could be offered: not while it is still being generated, and
// not when it is empty.
//
// One email per board member rather than one to all of them: members don't see
// each other's addresses, and the review-call link is per person (the phone
// briefing allowlist is enforced server-side, so offering the link to someone
// it would refuse is a dead end).
//
// A link is offered only when it would work for a board member TODAY. The AI
// summary and podcast are prepared in the background after publishing
// (src/lib/board-prep.ts tracks that run), so while it is working neither is
// offered — not linked, not attached — and the GET reports its progress for
// the dialog to poll. A half-written summary is never sent. The podcast is
// offered only once Drive confirms the audio file is really there.
//
// The summary and podcast links are opt-in per send (`include`), and sending
// SHARES whatever the email links or attaches: it switches that piece on for
// the board in the app first, so the link a member clicks, or the PDF they
// were handed, matches what they find when they sign in.
//
// REVIEW is allowed too, as a plain heads-up: the email says the agenda is a
// draft that may still change, carries only the sign-in and agenda links, and
// may attach the board agenda PDF (same full/open choice). The AI summary,
// podcast and review call are publish-time material (publishing is what
// prepares them), so none of them is offered or accepted for a draft. It goes only to the board members the
// district's review preview setting lets see it (anyone else would sign in to
// a 404).

const RECIPIENT_ROLES = ["SUPERUSER", "BOARD_PRESIDENT", "BOARD_MEMBER"] as const;
const MAX_MESSAGE_LENGTH = 2000;

type LinkState = { action: BoardNoticeAction; available: boolean; reason?: string };

async function loadContext(meetingId: string) {
  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: {
      id: true,
      title: true,
      date: true,
      time: true,
      location: true,
      status: true,
      aiSummaryVisibleToBoard: true,
      podcastAudioVisibleToBoard: true,
      phoneBriefingVisibleToBoard: true,
      podcastAudioDriveId: true,
    },
  });
  if (!meeting) return null;

  const { id: tenantId, slug } = await getTenantContext();
  const isReview = meeting.status === "REVIEW";
  const [summaryOn, showSummaryOn, podcastOn, callOn, callAllowlist, districtName, members, audience, prep] =
    await Promise.all([
      featureEnabled("aiItemSummaryEnabled"),
      featureEnabled("showSummary"),
      featureEnabled("aiPodcastEnabled"),
      featureEnabled("aiPhoneBriefingEnabled"),
      tenantId ? getTenantSetting("aiPhoneBriefingEmails", tenantId) : Promise.resolve(null),
      tenantId ? getTenantSetting("districtName", tenantId) : Promise.resolve(null),
      db.query.users.findMany({
        where: inArray(users.role, [...RECIPIENT_ROLES]),
        columns: { id: true, name: true, email: true, role: true },
        orderBy: (u, { asc }) => [asc(u.name)],
      }),
      getReviewPreviewAudience(),
      loadBoardPrepStatus(db, meetingId),
    ]);
  if (!prep) return null;

  const summaryFeature = summaryOn && showSummaryOn;
  const { summaries, podcast } = prep;
  const REVIEW_ONLY = "Sent once the agenda is published";
  const podcastBlocked = isReview
    ? REVIEW_ONLY
    : !podcastOn
      ? "The podcast is turned off"
      : !boardAudioWindowOpen(meeting.date)
      ? "The board can only play it for a week after the meeting"
      : podcast.running === "queued"
        ? "Will be generated after the summaries"
        : podcast.running
          ? "Being generated now"
          : !podcast.hasAudio
            ? podcast.failed
              ? "The last attempt failed. Try again from the Podcast Maker"
              : "Audio isn't ready yet"
            : null;
  const audioCheck =
    podcastBlocked === null && meeting.podcastAudioDriveId
      ? await checkAudio(meeting.podcastAudioDriveId, tenantId)
      : null;

  // Every link lands on something that opens for a board member once the
  // send has shared it.
  const links: LinkState[] = [
    { action: "agenda", available: true },
    isReview
      ? { action: "summary", available: false, reason: REVIEW_ONLY }
      : !summaryFeature
        ? { action: "summary", available: false, reason: "AI summaries are turned off" }
        : summaries.running
          ? { action: "summary", available: false, reason: "Summaries are still being generated" }
          : summaries.withSummary === 0
            ? { action: "summary", available: false, reason: "No item has a summary yet" }
            : { action: "summary", available: true },
    podcastBlocked
      ? { action: "podcast", available: false, reason: podcastBlocked }
      : audioCheck !== "live"
        ? {
            action: "podcast",
            available: false,
            reason:
              audioCheck === "missing"
                ? "The audio file is missing from Google Drive. Regenerate it in the Podcast Maker"
                : "Couldn't reach Google Drive to confirm the audio. Try again shortly",
          }
        : { action: "podcast", available: true },
    isReview
      ? { action: "call", available: false, reason: REVIEW_ONLY }
      : !callOn
        ? { action: "call", available: false, reason: "Phone briefings are turned off" }
        : !meeting.phoneBriefingVisibleToBoard
          ? { action: "call", available: false, reason: "Phone Briefing is off for this meeting" }
          : !boardAudioWindowOpen(meeting.date)
            ? { action: "call", available: false, reason: "The board can only request it for a week after the meeting" }
            : { action: "call", available: true },
  ];

  const shared = links.filter((l) => l.available).map((l) => l.action);
  const withEmail = members.filter((m) => m.email);
  // Same gate the meeting routes apply, so nobody is emailed a link to an
  // agenda they would be refused.
  const canOpen = withEmail.filter(
    // role is nullable in the schema; the query above only returns recipient roles.
    (m) => m.role !== null && !meetingHiddenFromViewer(meeting.status, { role: m.role }, audience)
  );
  const recipients = canOpen
    .map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      role: m.role,
      // The review call is per person: only board members and superusers may
      // request one, the Settings allowlist narrows further, and the call route
      // refuses everyone else.
      actions: shared.filter(
        (a) =>
          a !== "call" ||
          (canCallAboutMeeting(m.role, meeting.phoneBriefingVisibleToBoard, meeting.date) && featureEnabledForUser(true, callAllowlist, m.email))
      ),
    }));

  return {
    meeting,
    slug,
    districtName: districtName ?? "",
    links,
    recipients,
    /** Board members left out because the review preview setting hides it. */
    excludedCount: withEmail.length - canOpen.length,
    prep,
    summaryFeature,
  };
}

/**
 * Is the podcast audio really in Drive? A stored id is a claim: regenerating
 * trashes the old file before writing the new id. Only asked when the podcast
 * is otherwise offerable, so the dialog's polling while a run works makes no
 * Drive calls.
 */
async function checkAudio(
  driveFileId: string,
  tenantId: string | null
): Promise<"live" | "missing" | "unknown"> {
  try {
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    return (await driveFileIsLive(cred, driveFileId)) ? "live" : "missing";
  } catch (err) {
    console.error("[/api/meetings/notify-board] podcast audio check failed:", err);
    return "unknown";
  }
}

/** The dialog's view of the prep run: progress, and whether it can start one. */
function prepView(prep: BoardPrepStatus, summaryFeature: boolean) {
  return {
    summaries: {
      enabled: summaryFeature,
      running: prep.summaries.running,
      recommended: prep.summaries.recommended,
      recommendedDone: prep.summaries.recommendedDone,
      withSummary: prep.summaries.withSummary,
      shared: prep.summaries.shared,
      lastRunFailed: prep.summaries.lastRunFailed,
      canGenerate:
        summaryFeature &&
        !prep.summaries.running &&
        prep.summaries.recommendedDone < prep.summaries.recommended,
    },
    podcast: { running: prep.podcast.running, shared: prep.podcast.shared },
  };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const { id } = await params;

  const ctx = await loadContext(id);
  if (!ctx) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  return NextResponse.json({
    status: ctx.meeting.status,
    notifiable: ctx.meeting.status === "REVIEW" || ctx.meeting.status === "PUBLISHED",
    excludedCount: ctx.excludedCount,
    emailConfigured: Boolean(await getEmailConfig()),
    links: ctx.links,
    recipients: ctx.recipients,
    prep: prepView(ctx.prep, ctx.summaryFeature),
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const { id } = await params;

  const body = await request.json().catch(() => null);
  const userIds: unknown = body?.userIds;
  if (
    !Array.isArray(userIds) ||
    userIds.length === 0 ||
    !userIds.every((u) => typeof u === "string" && u.length > 0)
  ) {
    return NextResponse.json({ error: "Choose at least one board member" }, { status: 400 });
  }
  const message: unknown = body?.message ?? null;
  if (message !== null && typeof message !== "string") {
    return NextResponse.json({ error: "Message must be text" }, { status: 400 });
  }
  if (typeof message === "string" && message.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer` },
      { status: 400 }
    );
  }
  const include = {
    summary: body?.include?.summary === true,
    podcast: body?.include?.podcast === true,
    call: body?.include?.call === true,
  };
  const attach = parseAttach(body?.attach);
  if (attach === "invalid") {
    return NextResponse.json({ error: "Unknown attachment choice" }, { status: 400 });
  }
  const agenda: BoardNoticeAgenda = body?.agenda === undefined ? "public" : body.agenda;
  if (!isBoardNoticeAgenda(agenda)) {
    return NextResponse.json({ error: "Unknown agenda choice" }, { status: 400 });
  }

  const ctx = await loadContext(id);
  if (!ctx) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  // Board members cannot see a draft, so every link would 404.
  const meetingStatus = ctx.meeting.status;
  if (meetingStatus !== "REVIEW" && meetingStatus !== "PUBLISHED") {
    return NextResponse.json(
      { error: "Move the meeting to Review or publish it before notifying the board" },
      { status: 400 }
    );
  }

  // Review attaches the board agenda only; the summary is publish-time.
  if (meetingStatus === "REVIEW" && attach?.includes("summary")) {
    return NextResponse.json(
      { error: "The AI summary is sent once the agenda is published" },
      { status: 400 }
    );
  }

  const config = await getEmailConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Email is not configured for this site. Ask your platform administrator." },
      { status: 503 }
    );
  }

  // Re-checked here, not trusted from the dialog: the prep run may have
  // started, or the audio vanished, since the sender last looked.
  const linkFor = (a: BoardNoticeAction) => ctx.links.find((l) => l.action === a)!;
  const summaryWanted = include.summary || Boolean(attach?.includes("summary"));
  if (summaryWanted && !linkFor("summary").available) {
    return NextResponse.json(
      { error: `The AI summary can't be sent right now: ${linkFor("summary").reason}.` },
      { status: 409 }
    );
  }
  if (include.podcast && !linkFor("podcast").available) {
    return NextResponse.json(
      { error: `The podcast can't be sent right now: ${linkFor("podcast").reason}.` },
      { status: 409 }
    );
  }

  // Only ever board members of this district who can open this agenda: an id
  // that isn't one is dropped, not trusted.
  const wanted = new Set(userIds as string[]);
  const recipients = ctx.recipients.filter((r) => wanted.has(r.id));
  if (recipients.length === 0) {
    return NextResponse.json(
      { error: "None of those people are board members who can open this agenda" },
      { status: 400 }
    );
  }

  const baseUrl = (process.env.AUTH_URL?.trim() || new URL(request.url).origin).replace(/\/$/, "");

  // Rendered once and shared: every recipient is a board role, and a board role
  // gets the same board documents in the app. A failure to render is a failed
  // send, not a silent send without the PDF the sender asked for.
  let attachments: EmailAttachment[] | undefined;
  if (attach) {
    const rendered = await renderAttachments(id, ctx.districtName, attach, agenda);
    if ("error" in rendered) return rendered.error;
    attachments = rendered.files;
  }

  // Share before sending, so a member who clicks within seconds finds it.
  // Sharing is what the send is asking for; a later send failure does not
  // undo it, the same as flipping the switch in the Tools menu.
  const share: Partial<typeof meetings.$inferInsert> = {};
  if (summaryWanted && !ctx.prep.summaries.shared) share.aiSummaryVisibleToBoard = true;
  if (include.podcast && !ctx.prep.podcast.shared) share.podcastAudioVisibleToBoard = true;
  if (Object.keys(share).length > 0) {
    const db = await getTenantDb();
    await db
      .update(meetings)
      .set({ ...share, updatedAt: new Date() })
      .where(eq(meetings.id, id));
  }

  const outcomes = await Promise.allSettled(
    recipients.map((r) =>
      sendEmail(
        {
          ...boardNoticeEmail({
          to: r.email,
          recipientName: r.name,
          districtName: ctx.districtName,
          meetingTitle: ctx.meeting.title,
          meetingDate: ctx.meeting.date,
          meetingTime: ctx.meeting.time,
          meetingLocation: ctx.meeting.location,
          meetingId: ctx.meeting.id,
          meetingStatus,
          baseUrl,
          tenantSlug: ctx.slug,
          actions: r.actions.filter(
            (a) =>
              (a !== "summary" || include.summary) &&
              (a !== "podcast" || include.podcast) &&
              (a !== "call" || include.call)
          ),
          message: typeof message === "string" ? message : null,
          agenda,
          attached: attach,
          }),
          attachments,
        },
        config
      )
    )
  );

  const sent: string[] = [];
  const failed: { email: string; error: string }[] = [];
  outcomes.forEach((o, i) => {
    const email = recipients[i].email;
    if (o.status === "fulfilled") {
      sent.push(email);
    } else {
      console.error(`[/api/meetings/notify-board] send to user ${recipients[i].id} failed:`, o.reason);
      failed.push({ email, error: "Could not send" });
    }
  });
  console.log(
    `[/api/meetings/notify-board] meeting ${id}: sent ${sent.length}, failed ${failed.length}, ` +
      `agenda ${agenda}, attached ${attach ? attach.join("+") : "nothing"}, ` +
      `linked summary=${include.summary} podcast=${include.podcast} call=${include.call} ` +
      `(by ${result.user.id})`
  );

  return NextResponse.json(
    {
      sent,
      failed,
      shared: {
        summary: Boolean(share.aiSummaryVisibleToBoard),
        podcast: Boolean(share.podcastAudioVisibleToBoard),
      },
    },
    { status: sent.length > 0 ? 200 : 502 }
  );
}

/**
 * `attach` from the request body: the documents to attach, deduplicated and in
 * a fixed order. Null (nothing to attach) when absent or when no documents are
 * named; "invalid" for anything malformed.
 */
function parseAttach(raw: unknown): BoardNoticeDocument[] | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object") return "invalid";
  const { documents } = raw as { documents?: unknown };
  if (!Array.isArray(documents)) return "invalid";
  if (!documents.every((d) => (BOARD_NOTICE_DOCUMENTS as readonly unknown[]).includes(d))) {
    return "invalid";
  }
  const unique = BOARD_NOTICE_DOCUMENTS.filter((d) => documents.includes(d));
  return unique.length === 0 ? null : unique;
}

/**
 * The attached PDFs, built the way /agenda-pdf (public or board) and the
 * board /summary-pdf build them, the board ones optionally reduced to open
 * session.
 */
async function renderAttachments(
  meetingId: string,
  districtName: string,
  documents: BoardNoticeDocument[],
  agenda: BoardNoticeAgenda
): Promise<{ files: EmailAttachment[] } | { error: NextResponse }> {
  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    with: meetingWithRelations(),
  });
  if (!meeting) {
    return { error: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }
  const district = districtName || "School District";
  const files: EmailAttachment[] = [];

  const render = async (doc: BoardNoticeDocument): Promise<EmailAttachment | NextResponse> => {
    if (doc === "agenda") {
      // The public build does its own redaction (`boardVersion: false`).
      const boardVersion = agenda !== "public";
      const source = agenda === "board-open" ? openSessionOnly(meeting) : meeting;
      const { tocSections, meetingInfo } = buildAgendaModel(source, {
        districtName: district,
        boardVersion,
      });
      const { id: tenantId } = await getTenantContext();
      const logo = await loadMeetingLogo(tenantId);
      const bytes = boardVersion
        ? await createBasicBoardAgenda(tocSections, meetingInfo, logo)
        : await createBasicPublicAgenda(tocSections, meetingInfo, logo);
      return {
        filename: boardNoticeFileName("agenda", meeting, agenda),
        content: Buffer.from(bytes),
        contentType: "application/pdf",
      };
    }
    const sections = buildSummarySections(meeting, summaryVersionFor(agenda));
    if (sections.length === 0) {
      return NextResponse.json(
        { error: "No item has an AI summary yet, so there is no summary to attach" },
        { status: 400 }
      );
    }
    const bytes = await generateSummaryPdf({
      meetingTitle: meeting.title,
      meetingDate: meeting.date,
      meetingType: meeting.type,
      meetingTime: meeting.time || undefined,
      meetingLocation: meeting.location || undefined,
      districtName: district,
      isBoard: true,
      sections,
    });
    return {
      filename: boardNoticeFileName("summary", meeting, agenda),
      content: Buffer.from(bytes),
      contentType: "application/pdf",
    };
  };

  for (const doc of documents) {
    try {
      const out = await render(doc);
      if (out instanceof NextResponse) return { error: out };
      files.push(out);
    } catch (err) {
      console.error(`[/api/meetings/notify-board] ${doc} PDF render failed:`, err);
      const name = doc === "agenda" ? "agenda" : "summary";
      return {
        error: NextResponse.json(
          { error: `Could not create the ${name} PDF. Try again, or send without it.` },
          { status: 500 }
        ),
      };
    }
  }
  return { files };
}
