/**
 * Assemble everything `buildMinutesModeDocx` needs for one meeting.
 *
 * Extracted from the .docx download route when a second export — "Open in
 * Google", which converts the same bytes into a Google Doc — needed the
 * identical document. Two copies of this assembly would have drifted on the
 * first change to a letterhead override or a fallback, and then the file you
 * printed and the file you opened in Drive would word the same motion
 * differently. There is one builder and now one caller-side assembly feeding
 * it.
 */
import type { MinutesSize } from "@/lib/minutes/text-sizes";
import { type TenantDatabase } from "@/lib/db/tenant-db";
import {
  meetings,
  sections,
  agendaItems,
  itemMinutes,
  sectionMinutes,
  minutes,
  minutesFinalized,
  users,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { getDistrictName } from "@/lib/db/queries";
import { stripHtml } from "@/lib/minutes-motion";
import type { MinutesModeSection } from "@/ee";
import {
  getMinutesExportStyle,
  getMinutesMotionStyle,
  getMinutesSeedFromAgenda,
  getTenantSetting,
} from "@/lib/settings";
import {
  DEFAULT_MOTION_STYLE,
  withoutMotionData,
  type MotionSentenceData,
  type MotionStyle,
} from "@/lib/minutes-sentence";
import { resolveTimeZone, TIME_ZONE_SETTING_KEY } from "@/lib/time-zones";
import { loadMinutesHeader } from "@/lib/pdf/logo";
import type { MinutesHeaderLayout } from "@/lib/minutes/header-image";
import { minutesTitle, parseLetterhead, type MinutesLetterhead } from "./finalized-doc";
import { getBoardRoster, resolveVotesLastMemberId } from "@/lib/board-roster";
import {
  buildStarAssignments,
  itemStarKey,
  printedVoteOrder,
  sectionStarKey,
} from "@/lib/motion-star";

export interface MinutesDocxArgs {
  districtName: string;
  meetingTitle: string;
  meetingDate: string;
  headerDateLabel: string;
  headerLocation: string;
  sections: MinutesModeSection[];
  memberNames: Record<string, string>;
  timeZone: string;
  logoBytes?: Uint8Array;
  /** Where the image sits — see MINUTES_HEADER_LAYOUTS. */
  headerLayout?: MinutesHeaderLayout;
  /** The letterhead title and district lines' size — see MINUTES_HEADER_SIZE_SETTING_KEY. */
  headerSize?: MinutesSize;
  style: "outline" | "narrative";
  /** How each motion and its vote read — Settings › Minutes Tools. */
  motionStyle: MotionStyle;
  /** The same header split into the agenda PDF's lines, for finalized minutes. */
  letterhead: MinutesLetterhead;
}

type LetterheadMeeting = {
  id: string;
  title: string;
  date: string;
  time: string | null;
  location: string | null;
};

/**
 * The minutes header: the meeting's own title, date, time and location under
 * any overrides typed into the paper editor's letterhead (the `minutes` row —
 * the same one its header save PUTs to, so a download matches the screen).
 */
async function resolveLetterhead(db: TenantDatabase, meeting: LetterheadMeeting) {
  const defaultDistrictName = (await getDistrictName().catch(() => null)) ?? "District";
  const overrides = await db.query.minutes.findFirst({
    where: eq(minutes.meetingId, meeting.id),
    columns: {
      headerOrgName: true,
      headerTitle: true,
      headerDate: true,
      headerLocation: true,
    },
  });
  const districtName = overrides?.headerOrgName || defaultDistrictName;
  const meetingTitle = overrides?.headerTitle || meeting.title;
  // Same computation as the paper editor's `meetingDateLabel` — kept in sync
  // by hand, same as every other ad hoc "long" date format in this codebase.
  const longDate = new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const headerDateLabel =
    overrides?.headerDate || `${longDate}${meeting.time ? ` · ${meeting.time}` : ""}`;
  const letterhead: MinutesLetterhead = {
    title: minutesTitle(meetingTitle),
    districtName,
    // An override is one line of the secretary's own wording, time included;
    // splitting it back into date and time would be guessing.
    dateLine: overrides?.headerDate || longDate,
    timeLine: overrides?.headerDate ? "" : meeting.time ?? "",
    locationLine: overrides?.headerLocation || meeting.location || "",
  };
  return { districtName, meetingTitle, headerDateLabel, letterhead };
}

/**
 * The finalized-minutes header for one meeting: the one the secretary edited
 * when there is one, else what the meeting and the paper editor's overrides
 * say. Null when the meeting does not exist.
 */
export async function loadMinutesLetterhead(
  db: TenantDatabase,
  meetingId: string
): Promise<MinutesLetterhead | null> {
  const stored = await db.query.minutesFinalized.findFirst({
    where: eq(minutesFinalized.meetingId, meetingId),
    columns: { letterhead: true },
  });
  const edited = parseLetterhead(stored?.letterhead);
  if (edited) return edited;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, title: true, date: true, time: true, location: true },
  });
  if (!meeting) return null;
  return (await resolveLetterhead(db, meeting)).letterhead;
}

/** Null when the meeting does not exist. */
export async function buildMinutesDocxArgs(
  db: TenantDatabase,
  meetingId: string,
  tenantId: string | null
): Promise<MinutesDocxArgs | null> {
  const id = meetingId;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    with: {
      sections: {
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            orderBy: [asc(agendaItems.sortOrder)],
          },
        },
      },
    },
  });
  if (!meeting) return null;

  const [minutesRows, sectionMinutesRows] = await Promise.all([
    db.query.itemMinutes.findMany({
      where: eq(itemMinutes.meetingId, id),
    }),
    db.query.sectionMinutes.findMany({
      where: eq(sectionMinutes.meetingId, id),
    }),
  ]);
  const minutesByItemId = new Map(
    minutesRows.map((row) => [row.agendaItemId, row])
  );
  const sectionMinutesBySectionId = new Map(
    sectionMinutesRows.map((row) => [row.sectionId, row])
  );

  // Resolve any user IDs referenced by motions or votes — pulled from the full
  // user list rather than only BOARD_MEMBER memberships so historical votes
  // from members whose role has since changed still render with a real name.
  const referencedIds = new Set<string>();
  for (const row of [...minutesRows, ...sectionMinutesRows]) {
    if (row.motionByUserId) referencedIds.add(row.motionByUserId);
    if (row.secondedByUserId) referencedIds.add(row.secondedByUserId);
    const votes = (row.votes ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(votes)) referencedIds.add(k);
  }

  const memberNames: Record<string, string> = {};
  if (referencedIds.size > 0) {
    const rows = await db
      .select({ id: users.id, name: users.name })
      .from(users);
    for (const r of rows) {
      if (referencedIds.has(r.id) && r.name) memberNames[r.id] = r.name;
    }
  }

  // A district may start minutes empty instead of from the agenda text.
  const seedFromAgenda = await getMinutesSeedFromAgenda(tenantId).catch(() => false);

  const style = await getMinutesExportStyle(tenantId).catch(() => "outline" as const);
  const motionStyle = await getMinutesMotionStyle(tenantId).catch(() => DEFAULT_MOTION_STYLE);

  const head = await resolveLetterhead(db, meeting);
  const districtName = head.districtName;
  const meetingTitle = head.meetingTitle;
  const headerDateLabel = head.headerDateLabel;
  const headerLocation = head.letterhead.locationLine;

  // Names print in the order they were called — the motion tracker's rotation,
  // the same rows the secretary recorded on. Built from every section and item
  // (private ones included) so the rotation lands where the tracker put it.
  const roster = await getBoardRoster(db);
  const votesLastMemberId = await resolveVotesLastMemberId(roster, tenantId).catch(() => null);
  const starAssignments = buildStarAssignments(meeting.id, meeting.sections, roster, votesLastMemberId);
  const orderFor = (key: string, isRollCall: boolean) =>
    printedVoteOrder(roster, votesLastMemberId, starAssignments[key] ?? null, isRollCall);

  // A committee meeting keeps its motions and attendance in the notes; any
  // motion data recorded before the switch was turned on stays in the rows
  // but does not print.
  const motionsOf = <T extends MotionSentenceData>(entry: T): T =>
    meeting.motionsInNotes ? withoutMotionData(entry) : entry;

  const docxSections: MinutesModeSection[] = meeting.sections.map((s) => {
    const sm = sectionMinutesBySectionId.get(s.id);
    const sectionVotes = (sm?.votes ?? {}) as Record<string, "yes" | "no" | "abstain">;
    return motionsOf({
    title: s.title,
    isPrivate: s.isPrivate,
    notesHtml: sm?.notes ?? "",
    descriptionHtml: seedFromAgenda ? s.description ?? "" : "",
    motionText: sm?.motionText ?? "",
    // The agenda's proposed motion prints only as the starting text of an
    // untouched motion, so it follows the same switch as the description.
    recommendedAction: seedFromAgenda ? stripHtml(s.motion ?? "") : "",
    motionByUserId: sm?.motionByUserId ?? null,
    secondedByUserId: sm?.secondedByUserId ?? null,
    votes: sectionVotes,
    motionResult:
      sm?.motionResult === "CARRIED" || sm?.motionResult === "FAILED"
        ? sm.motionResult
        : null,
    votedAt: sm?.votedAt?.toISOString() ?? null,
    voteOrder: orderFor(sectionStarKey(s.id), false),
    // A skipped item is on the agenda but not in the minutes: it is dropped
    // here, so the DOCX and the Google Doc never see it. (The star rotation
    // above was built from every item, so the rest keep their turns.)
    items: s.items
      .filter((i) => !minutesByItemId.get(i.id)?.skipped)
      .map((i) => {
        const m = minutesByItemId.get(i.id);
        const votes = (m?.votes ?? {}) as Record<string, "yes" | "no" | "abstain">;
        return motionsOf({
          title: i.title,
          notesHtml: m?.notes ?? "",
          descriptionHtml: seedFromAgenda ? i.description ?? "" : "",
          recommendedAction: seedFromAgenda ? i.recommendedAction ?? "" : "",
          recommendedActionType: i.recommendedActionType ?? "MOTION",
          motionText: m?.motionText ?? "",
          motionByUserId: m?.motionByUserId ?? null,
          secondedByUserId: m?.secondedByUserId ?? null,
          votes,
          motionResult:
            m?.motionResult === "CARRIED" || m?.motionResult === "FAILED"
              ? m.motionResult
              : null,
          votedAt: m?.votedAt?.toISOString() ?? null,
          voteOrder: orderFor(itemStarKey(i.id), i.recommendedActionType === "ROLL_CALL"),
        });
      }),
    });
  });

  const timeZone = resolveTimeZone(
    tenantId ? await getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId).catch(() => null) : null
  );

  // The district's minutes header image, else the packet's logo, so minutes
  // without a header of their own carry the same letterhead as the agenda.
  const header = await loadMinutesHeader(tenantId).catch(() => undefined);

  return {
    timeZone,
    logoBytes: header?.logoBytes,
    headerLayout: header?.layout,
    headerSize: header?.size,
    letterhead: head.letterhead,
    districtName,
    meetingTitle,
    meetingDate: meeting.date,
    headerDateLabel,
    headerLocation,
    sections: docxSections,
    memberNames,
    style,
    motionStyle,
  };
}

/** The download's filename, shared so both exports name the file alike. */
export function minutesDocxFileName(meetingDate: string): string {
  return `${meetingDate}-Minutes.docx`;
}
