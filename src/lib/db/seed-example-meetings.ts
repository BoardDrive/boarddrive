import type { TenantDatabase } from "./tenant-db";
import { meetings, sections, agendaItems } from "./schema";

function formatDate(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function offsetDate(base: Date, offsetDays: number): string {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return formatDate(d);
}

async function insertMeeting(db: TenantDatabase, params: {
  userId: string | null;
  title: string;
  date: string;
  status: "DRAFT" | "PUBLISHED";
  sectionTitles: string[];
  firstItem: { title: string; description: string };
}) {
  const [meeting] = await db
    .insert(meetings)
    .values({
      title: params.title,
      type: "REGULAR",
      date: params.date,
      time: "7:00 PM",
      location: "District Board Room",
      status: params.status,
    })
    .returning();

  for (let i = 0; i < params.sectionTitles.length; i++) {
    const rawTitle = params.sectionTitles[i];
    const [section] = await db
      .insert(sections)
      .values({
        meetingId: meeting.id,
        title: `${i + 1}. ${rawTitle}`,
        sortOrder: i + 1,
        isPrivate: false,
      })
      .returning();

    if (i === 0) {
      await db.insert(agendaItems).values({
        sectionId: section.id,
        title: `A. ${params.firstItem.title}`,
        description: params.firstItem.description,
        sortOrder: 1,
        status: "READY_TO_PUBLISH",
        createdBy: params.userId ?? undefined,
      });
    }
  }
}

// Seeds ONE example meeting, dated in the future, for a newly-created tenant.
// It gets numbered sections and a Roll Call item in the first section.
// Failures are swallowed by callers — seeding is a nicety, not a requirement.
//
// One, not the two it used to seed (a PUBLISHED one 6 days out and a DRAFT
// three weeks out). Two reasons, and the first applies to every plan: a new
// district's first job is to replace the example with its real agenda, and a
// second example is a second thing to delete. The other is that FREE allows
// exactly one scheduled meeting (FREE_MEETING_LIMIT in plan-limits.ts), so
// seeding two put a district over its own limit before anyone signed in.
//
// It stays PUBLISHED and future-dated so a new district sees the whole
// pipeline working — it appears on the dashboard, in the archive, and on the
// public agenda — rather than a draft that looks like nothing has happened.
// A FREE district starts exactly at its allowance: this example IS its first
// meeting, to be edited into the real one.
export async function seedExampleMeetings(db: TenantDatabase, params: {
  userId?: string | null;
  sectionTitles: string[];
}): Promise<void> {
  if (params.sectionTitles.length === 0) return;

  const today = new Date();
  const userId = params.userId ?? null;

  await insertMeeting(db, {
    userId,
    title: "Regular Board Meeting (Example)",
    date: offsetDate(today, 6),
    status: "PUBLISHED",
    sectionTitles: params.sectionTitles,
    firstItem: {
      title: "Roll Call",
      description: "Secretary will call the roll of board members and note attendance for the record.",
    },
  });
}
