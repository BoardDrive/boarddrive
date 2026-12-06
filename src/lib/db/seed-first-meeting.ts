/**
 * The one meeting a self-serve district starts with — theirs, not an example.
 *
 * Separate from seed-example-meetings.ts on purpose. That module seeds a
 * sample agenda for a district a platform admin created, and the first thing
 * anyone does with a sample is delete it. A district that signed itself up
 * told us its next board meeting date on the way in, so its first meeting can
 * be the real one, waiting in the builder with the default sections already
 * laid out.
 *
 * It also matters for the FREE plan's one-meeting-at-a-time limit: seeding an
 * example AND creating their real meeting would put a brand-new district over
 * its own cap before it ever signed in.
 *
 * DRAFT, not PUBLISHED: an agenda with nothing on it is not a notice, and
 * publishing is the deliberate act that starts the district's own posting
 * obligations.
 */
import type { TenantDatabase } from "./tenant-db";
import { agendaItems, meetings, sections } from "./schema";

export interface SeedFirstMeetingOptions {
  /** YYYY-MM-DD, validated by the caller. */
  date: string;
  time: string;
  location: string;
  sectionTitles: string[];
}

export async function seedFirstMeeting(
  db: TenantDatabase,
  options: SeedFirstMeetingOptions
): Promise<{ id: string }> {
  const [meeting] = await db
    .insert(meetings)
    .values({
      title: "Regular Board Meeting",
      type: "REGULAR",
      date: options.date,
      time: options.time,
      location: options.location,
      status: "DRAFT",
    })
    .returning();

  for (let i = 0; i < options.sectionTitles.length; i++) {
    const [section] = await db
      .insert(sections)
      .values({
        meetingId: meeting.id,
        title: `${i + 1}. ${options.sectionTitles[i]}`,
        sortOrder: i + 1,
        isPrivate: false,
      })
      .returning();

    // One item under the first section, so the builder opens on something
    // rather than an empty outline the secretary has to interpret.
    if (i === 0) {
      await db.insert(agendaItems).values({
        sectionId: section.id,
        title: "A. Roll Call",
        description: "",
        sortOrder: 1,
        status: "DRAFT",
      });
    }
  }

  return { id: meeting.id };
}
