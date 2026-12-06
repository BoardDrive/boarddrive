import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, publicNoticeRecipients } from "@/lib/db/schema";
import { getTenantSetting } from "@/lib/settings";
import { getTenantContext } from "@/lib/tenant";
import { getEmailConfig, recipientFailureMessage, sendEmail } from "@/lib/email/send";
import { getPublicArchiveMode, getPublicViewDelayHours } from "@/lib/db/queries";
import type { PublicArchiveMode } from "@/lib/public-archive";
import { formatReleaseMoment, publicNoticeEmail } from "@/lib/email/public-notice";
import { publicReleaseAt } from "@/lib/public-visibility";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";

// GET  /api/meetings/[id]/notify-public — the press list, and when the agenda
//      opens to the public (SUPERUSER)
// POST /api/meetings/[id]/notify-public — send it. Body: { recipientIds: string[],
//      message?: string } (SUPERUSER)
//
// The press-list counterpart of notify-board, and deliberately much smaller:
// the email is a link to the PUBLIC agenda and the moment it opens. No sign-in,
// no attachments, no AI material, no choice of agenda — a recipient is outside
// the district, so there is nothing here to widen.
//
// PUBLISHED only. A draft or review agenda is not public, so the link would
// 404 for good, not just until the release moment.
//
// And only when anonymous visitors can open the agenda page — the public
// archive mode is "full". With "agendas require sign-in" on, the link would send
// a reporter to a login page, so the route refuses rather than send it.
//
// One email per address: outlets do not see each other's addresses.

const MAX_MESSAGE_LENGTH = 2000;

async function loadContext(meetingId: string) {
  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, title: true, date: true, time: true, location: true, status: true },
  });
  if (!meeting) return null;

  const { id: tenantId, slug } = await getTenantContext();

  // Fail closed: if the privacy question cannot be answered, nothing is sent.
  // The email links to the public agenda PAGE, which anonymous visitors reach
  // only in "full" mode. Under "pdf" that link would 404, so it is refused the
  // same as "hidden".
  let mode: PublicArchiveMode = "hidden";
  try {
    mode = await getPublicArchiveMode(meeting.id);
  } catch (err) {
    console.error("[/api/meetings/notify-public] archive mode check failed, blocking:", err);
  }

  const [delayHours, districtName, timeZoneSetting, recipients] = await Promise.all([
    getPublicViewDelayHours(),
    tenantId ? getTenantSetting("districtName", tenantId) : Promise.resolve(null),
    tenantId ? getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId) : Promise.resolve(null),
    db
      .select({
        id: publicNoticeRecipients.id,
        email: publicNoticeRecipients.email,
        name: publicNoticeRecipients.name,
      })
      .from(publicNoticeRecipients)
      .orderBy(asc(publicNoticeRecipients.name), asc(publicNoticeRecipients.email)),
  ]);

  const timeZone = resolveTimeZone(timeZoneSetting);
  // Same zone the gate reads the meeting time in (getPublicViewGate), so the
  // time in the email is the moment a reporter's click starts to work.
  const releaseAt = publicReleaseAt(meeting, delayHours, timeZone);
  const now = new Date();
  const opensLater = releaseAt !== null && releaseAt.getTime() > now.getTime();

  const blocked =
    meeting.status !== "PUBLISHED"
      ? "Publish the agenda first. Only a published agenda can be opened by the public."
      : mode === "hidden"
        ? "This district requires sign-in to view agendas, so the public link wouldn't open. Change it in Settings → Public Agenda Visibility."
        : mode === "pdf"
          ? "This district's public archive shows agenda PDFs only, so there is no public agenda page to link to. Full agenda pages come with the Public Portal."
          : null;

  return {
    meeting,
    slug,
    districtName: districtName ?? "",
    timeZone,
    releaseAt,
    now,
    opensLater,
    blocked,
    recipients,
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
    blocked: ctx.blocked,
    emailConfigured: Boolean(await getEmailConfig()),
    /** What the email will say. Null when the agenda is open to the public already. */
    opensAt: ctx.opensLater ? formatReleaseMoment(ctx.releaseAt!, ctx.timeZone) : null,
    recipients: ctx.recipients,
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
  const recipientIds: unknown = body?.recipientIds;
  if (
    !Array.isArray(recipientIds) ||
    recipientIds.length === 0 ||
    !recipientIds.every((r) => typeof r === "string" && r.length > 0)
  ) {
    return NextResponse.json({ error: "Choose at least one address" }, { status: 400 });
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

  const ctx = await loadContext(id);
  if (!ctx) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  if (ctx.blocked) return NextResponse.json({ error: ctx.blocked }, { status: 400 });

  const config = await getEmailConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Email is not configured for this site. Ask your platform administrator." },
      { status: 503 }
    );
  }

  // Only addresses that are on this district's list: an id that isn't is
  // dropped, never trusted.
  const wanted = new Set(recipientIds as string[]);
  const recipients = ctx.recipients.filter((r) => wanted.has(r.id));
  if (recipients.length === 0) {
    return NextResponse.json({ error: "None of those addresses are on the list" }, { status: 400 });
  }

  const baseUrl = (process.env.AUTH_URL?.trim() || new URL(request.url).origin).replace(/\/$/, "");

  const outcomes = await Promise.allSettled(
    recipients.map((r) =>
      sendEmail(
        publicNoticeEmail({
          to: r.email,
          districtName: ctx.districtName,
          meetingTitle: ctx.meeting.title,
          meetingDate: ctx.meeting.date,
          meetingTime: ctx.meeting.time,
          meetingLocation: ctx.meeting.location,
          meetingId: ctx.meeting.id,
          baseUrl,
          tenantSlug: ctx.slug,
          releaseAt: ctx.releaseAt,
          timeZone: ctx.timeZone,
          now: ctx.now,
          message: typeof message === "string" ? message : null,
        }),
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
      console.error(`[/api/meetings/notify-public] send to ${recipients[i].id} failed:`, o.reason);
      failed.push({ email, error: recipientFailureMessage(o.reason) });
    }
  });
  console.log(
    `[/api/meetings/notify-public] meeting ${id}: sent ${sent.length}, failed ${failed.length}, ` +
      `opens ${ctx.opensLater ? ctx.releaseAt!.toISOString() : "now"} (by ${result.user.id})`
  );

  return NextResponse.json({ sent, failed }, { status: sent.length > 0 ? 200 : 502 });
}
