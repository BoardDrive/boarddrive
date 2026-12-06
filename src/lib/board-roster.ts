/**
 * Board roster reads shared by the motion tracking PDF and Minutes Mode.
 *
 * Both need the same two facts: who is on the board, and who votes last. The
 * votes-last member is excluded from the ★ rotation, so resolving it in one
 * place is what keeps the printed sheet and the on-screen grid in agreement.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { agendaItems, meetings, sections, users } from "./db/schema";
import type { TenantDatabase } from "./db/tenant-db";
import { getTenantSetting } from "./settings";
import {
  buildStarAssignments,
  VOTES_LAST_NONE,
  VOTES_LAST_SETTING_KEY,
  type StarMember,
} from "./motion-star";
import { ADMIN_SPEAKER_ROLES, BOARD_SPEAKER_ROLES } from "./minutes-speakers";
import { PLATFORM_ADMIN_USER_ID } from "./platform-admin";

export interface BoardRosterMember {
  id: string;
  name: string;
  role: string | null;
}

/** Board members + board presidents, in no particular order (callers sort). */
export async function getBoardRoster(db: TenantDatabase): Promise<BoardRosterMember[]> {
  return db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(inArray(users.role, ["BOARD_MEMBER", "BOARD_PRESIDENT"]));
}

/**
 * Everyone the minutes "Replace with name" list pulls in automatically: the
 * board plus the district's administrators (ADMIN and SUPERUSER). The
 * platform admin's shadow row is an FK target, not a person, so it never
 * appears.
 */
export async function getMinutesSpeakerPeople(db: TenantDatabase): Promise<BoardRosterMember[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(inArray(users.role, [...BOARD_SPEAKER_ROLES, ...ADMIN_SPEAKER_ROLES]));
  return rows.filter((r) => r.id !== PLATFORM_ADMIN_USER_ID);
}

/**
 * Who votes last (and is therefore never starred):
 *   1. the saved tenant setting, when it still names a current board member;
 *   2. the sentinel "NONE" — the secretary explicitly chose nobody;
 *   3. otherwise the BOARD_PRESIDENT role, but ONLY when exactly one person
 *      holds it.
 *
 * Districts do assign BOARD_PRESIDENT to more than one person (it grants
 * viewing permissions, not just the title), so with two or more holders the
 * role no longer says who votes last. Pinning whichever one sorts first would
 * be an arbitrary guess that looks like a decision and that nobody would catch
 * — so we pin nobody and wait for an explicit choice.
 */
export async function resolveVotesLastMemberId(
  members: BoardRosterMember[],
  tenantId: string | null
): Promise<string | null> {
  const saved = tenantId ? await getTenantSetting(VOTES_LAST_SETTING_KEY, tenantId) : null;
  if (saved === VOTES_LAST_NONE) return null;
  if (saved && members.some((m) => m.id === saved)) return saved;

  const presidents = members.filter((m) => m.role === "BOARD_PRESIDENT");
  return presidents.length === 1 ? presidents[0].id : null;
}

/**
 * The meeting's ★ assignments — who votes first on each motion — computed
 * from EVERY section and item in agenda order, private ones included.
 *
 * The rotation advances once per motion block, so the input must be exactly
 * the list the printed motion tracker walks, or every motion after a missing
 * block lands one person off. That is why this reads the agenda itself rather
 * than taking a caller's (possibly privacy-filtered) copy: Minutes Mode and
 * the minutes editors both go through here, and the PDF builds from the same
 * query shape. Null when the meeting does not exist.
 */
export async function meetingStarAssignments(
  db: TenantDatabase,
  meetingId: string,
  members: StarMember[],
  votesLastMemberId: string | null
): Promise<Record<string, string> | null> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true },
    with: {
      sections: {
        columns: { id: true, motion: true },
        orderBy: [asc(sections.sortOrder)],
        with: {
          items: {
            columns: { id: true, recommendedAction: true, recommendedActionType: true },
            orderBy: [asc(agendaItems.sortOrder)],
          },
        },
      },
    },
  });
  if (!meeting) return null;
  return buildStarAssignments(meeting.id, meeting.sections, members, votesLastMemberId);
}
