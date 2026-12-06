import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { meetingChronologicalOrder } from "@/lib/db/meeting-order";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { canViewDraftMeeting } from "@/lib/permissions";
import { canSeeReviewMeetings, getPublicArchiveMode, getPublicViewGate } from "@/lib/db/queries";
import type { PublicArchiveMode } from "@/lib/public-archive";
import { isPubliclyVisible } from "@/lib/public-visibility";
import { DEFAULT_TIME_ZONE } from "@/lib/time-zones";
import { warmHead } from "@/lib/warm-head";

// GET /api/meetings/sidebar
// Lightweight feed for the sidebar's quick-link sub-lists:
//   - upcoming: meetings with date >= today (Central Time), soonest first
//   - archived: meetings with status PUBLISHED, most recent first
// Limit 3 each so the nav can append an active-but-not-in-list meeting as a third entry.
const LIMIT = 3;

// Answers <ReturnWarmup />'s warm-up without running GET (src/lib/warm-head.ts).
export const HEAD = warmHead;

export async function GET() {
  const user = await getAuthUser();

  // A district can require sign-in for agendas entirely. This feed named
  // published meetings to anonymous callers regardless, so the switch leaked
  // meeting titles and dates even though every page honored it. Fails closed,
  // matching meetingAccessDenied.
  //
  // The sidebar links each meeting to its agenda page, which is Public Portal
  // content, so an anonymous caller gets a list only in "full" mode. Under
  // "pdf" the archive page is where the tiles and PDFs are.
  if (!user) {
    let mode: PublicArchiveMode = "hidden";
    try {
      mode = await getPublicArchiveMode();
    } catch (err) {
      console.error("[/api/meetings/sidebar] archive mode check failed, hiding:", err);
    }
    if (mode !== "full") {
      return NextResponse.json({ upcoming: [], archived: [] });
    }
  }

  const db = await getTenantDb();

  // Today in Central Time — matches getDashboardMeetings so the sidebar agrees
  // with what the dashboard shows.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // Which statuses this caller may be told about at all. DRAFT is the agenda
  // writers' (canViewDraftMeeting); REVIEW is whoever the district shares the
  // preview with. This feed names a meeting's title and date, so it has to ask
  // both questions the meeting page asks — anything it lists but the meeting
  // page would refuse is a title and date disclosed ahead of a 404.
  const visibilityFilter = canViewDraftMeeting(user)
    ? undefined
    : (await canSeeReviewMeetings(user))
      ? inArray(meetings.status, ["PUBLISHED", "REVIEW"])
      : eq(meetings.status, "PUBLISHED");

  // `time` is selected only to evaluate the publish-delay embargo below; it is
  // not part of the response shape.
  const columns = {
    id: meetings.id,
    title: meetings.title,
    date: meetings.date,
    time: meetings.time,
    status: meetings.status,
  };

  const [upcomingRows, archivedRows] = await Promise.all([
    db
      .select(columns)
      .from(meetings)
      .where(and(gte(meetings.date, today), visibilityFilter))
      .orderBy(...meetingChronologicalOrder("asc"))
      .limit(LIMIT),
    db
      .select(columns)
      .from(meetings)
      .where(and(eq(meetings.status, "PUBLISHED"), lt(meetings.date, today)))
      .orderBy(...meetingChronologicalOrder("desc"))
      .limit(LIMIT),
  ]);

  // An upcoming PUBLISHED meeting can still be embargoed from anonymous
  // visitors — naming it here disclosed the title and date ahead of the window.
  // Past meetings (`archived`) are never embargoed.
  // The district's zone is how "6:00 PM" is read, same as meetingAccessDenied —
  // this feed must open a meeting at the instant the meeting page does.
  const { delayHours, timeZone } = user
    ? { delayHours: 0, timeZone: DEFAULT_TIME_ZONE }
    : await getPublicViewGate();
  const visible = (rows: typeof upcomingRows) =>
    rows
      .filter((m) => m.status !== "PUBLISHED" || isPubliclyVisible(m, user, delayHours, timeZone))
      .map(({ id, title, date }) => ({ id, title, date }));

  return NextResponse.json({
    upcoming: visible(upcomingRows),
    archived: visible(archivedRows),
  });
}
