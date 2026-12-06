/**
 * POST /api/signup/finish — create the new district's first meeting and hand
 * the person their first session.
 *
 * The second half of what POST /api/signup used to do in one request. Split so
 * provisioning can start the moment the web address is chosen and run while
 * the person fills in their meeting; this route then has only fast work left.
 *
 * Authorized by the same signed Google identity cookie provisioning used. The
 * district is the one that identity's domain claim points at — never a slug
 * from the request — and the identity's address must be that district's
 * SUPERUSER, which provisioning created moments ago. A district older than
 * FINISH_WINDOW_MS is refused: this is the end of a signup, not a second way
 * into an established district.
 *
 * The session comes from a one-time handoff (src/lib/signup/handoff.ts) traded
 * by the `signup-handoff` provider, so there is no second trip through Google.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { isMultiTenant } from "@/lib/deployment";
import { getTenantDb } from "@/lib/db/tenant-db";
import { settings, users } from "@/lib/db/schema";
import { seedFirstMeeting } from "@/lib/db/seed-first-meeting";
import { DEFAULT_AGENDA_SECTIONS } from "@/lib/db/provision-tenant";
import { getTenantBySlug } from "@/lib/tenant";
import {
  SIGNUP_COOKIE,
  decodeSignupIdentity,
  signupCookieOptions,
} from "@/lib/signup/identity";
import { findDomainClaim } from "@/lib/signup/domain";
import {
  SIGNUP_ATTEMPT_LIMIT,
  clientIp,
  signupRateLimited,
} from "@/lib/signup/rate-limit";
import {
  SIGNUP_HANDOFF_COOKIE,
  SIGNUP_HANDOFF_MAX_AGE,
  mintSignupHandoff,
} from "@/lib/signup/handoff";

const DEFAULT_MEETING_TIME = "7:00 PM";
const DEFAULT_MEETING_LOCATION = "Meeting Room";

/** How long after provisioning this route still treats a district as new. */
const FINISH_WINDOW_MS = 60 * 60 * 1000;

/** Today in the server's own timezone, as YYYY-MM-DD. */
function today(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export async function POST(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const ip = clientIp(request.headers);
  if (signupRateLimited(`${ip}:finish`, SIGNUP_ATTEMPT_LIMIT)) {
    return NextResponse.json(
      { error: "Too many attempts from this connection. Try again later." },
      { status: 429 }
    );
  }

  const identity = decodeSignupIdentity(request.cookies.get(SIGNUP_COOKIE)?.value);
  if (!identity) {
    return NextResponse.json(
      { error: "Your sign-in expired. Sign in to your new organization to continue." },
      { status: 401 }
    );
  }

  const body = await request.json().catch(() => null);
  const meetingDate = typeof body?.meetingDate === "string" ? body.meetingDate.trim() : "";
  const meetingTime =
    typeof body?.meetingTime === "string" && body.meetingTime.trim()
      ? body.meetingTime.trim()
      : DEFAULT_MEETING_TIME;
  const meetingLocation =
    typeof body?.meetingLocation === "string" && body.meetingLocation.trim()
      ? body.meetingLocation.trim()
      : DEFAULT_MEETING_LOCATION;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(meetingDate)) {
    return NextResponse.json({ error: "Invalid date format. Expected YYYY-MM-DD" }, { status: 400 });
  }
  if (meetingDate < today()) {
    return NextResponse.json(
      { error: "Choose your next board meeting — that date has passed." },
      { status: 400 }
    );
  }
  if (meetingTime.length > 50 || meetingLocation.length > 255) {
    return NextResponse.json({ error: "Meeting time or location is too long." }, { status: 400 });
  }

  // The district this identity just created — from the verified domain, not
  // from anything the browser sent.
  const claim = await findDomainClaim(identity.domain);
  const tenant = claim?.tenantSlug ? await getTenantBySlug(claim.tenantSlug) : null;
  if (
    !tenant ||
    tenant.id !== claim?.tenantId ||
    tenant.status !== "ACTIVE" ||
    Date.now() - tenant.createdAt.getTime() > FINISH_WINDOW_MS
  ) {
    return NextResponse.json({ error: "No new organization to finish setting up." }, { status: 404 });
  }

  const db = await getTenantDb(tenant.id);
  const owner = await db.query.users.findFirst({
    where: and(eq(users.email, identity.email), eq(users.role, "SUPERUSER")),
    columns: { id: true },
  });
  if (!owner) {
    return NextResponse.json({ error: "No new organization to finish setting up." }, { status: 404 });
  }

  // Seed only into an empty district, so a retried request (a double click, a
  // network blip after the INSERT) does not put a FREE district over its
  // one-meeting cap.
  try {
    const existing = await db.query.meetings.findFirst({ columns: { id: true } });
    if (!existing) {
      await seedFirstMeeting(db, {
        date: meetingDate,
        time: meetingTime,
        location: meetingLocation,
        sectionTitles: DEFAULT_AGENDA_SECTIONS,
      });
    }
  } catch (err) {
    // Non-fatal: the district works without it, and a secretary who lands on
    // an empty dashboard can create the meeting themselves.
    console.error("[/api/signup/finish] failed to seed the first meeting:", err);
  }

  // The chosen time and location prefill every later meeting. Best-effort for
  // the same reason.
  try {
    await db
      .insert(settings)
      .values([
        { key: "defaultMeetingTime", value: meetingTime },
        { key: "defaultLocation", value: meetingLocation },
      ])
      .onConflictDoNothing();
  } catch (err) {
    console.error("[/api/signup/finish] failed to seed meeting defaults:", err);
  }

  const dashboard = `/${tenant.slug}/dashboard`;

  // A failed mint is not a failed signup: the client falls back to the
  // ordinary Google sign-in, which bd-login-tenant (set by provisioning)
  // already points at this district.
  let handoff: string | null = null;
  try {
    handoff = await mintSignupHandoff(db, tenant.slug, identity.email);
  } catch (err) {
    console.error("[/api/signup/finish] failed to mint the session handoff:", err);
  }

  const res = NextResponse.json({ dashboard, handoff: handoff !== null });
  if (handoff) {
    res.cookies.set(SIGNUP_HANDOFF_COOKIE, handoff, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth",
      maxAge: SIGNUP_HANDOFF_MAX_AGE,
    });
  }
  // Signup is over; the identity has done its job.
  res.cookies.set(SIGNUP_COOKIE, "", signupCookieOptions(0));
  return res;
}
