import type { MeetingType } from "@/lib/types";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { sections, agendaItems } from "@/lib/db/schema";
import { getTemplate, resolveTemplateForType } from "@/lib/templates";
import { splitTitle } from "@/lib/agenda-titles";
import { renumberMeetingSections, renumberSectionItems } from "@/lib/db/agenda-renumber";

export interface AppliedTemplate {
  sectionsCreated: number;
  itemsCreated: number;
  templateId?: string;
  templateName?: string;
}

/**
 * Fill a meeting that has no sections yet from a template: `templateId` when
 * given, else the one resolved for the meeting's type (the ★ default). Shared
 * by POST /api/meetings (create and fill in one request) and
 * POST /api/meetings/[id]/apply-template. The caller checks the meeting is
 * empty.
 */
export async function applyTemplateToMeeting(
  db: TenantDatabase,
  args: { meetingId: string; meetingType: MeetingType; templateId?: string; createdBy: string },
): Promise<AppliedTemplate> {
  const { meetingId: id, createdBy } = args;
  const template = args.templateId
    ? await getTemplate(args.templateId)
    : await resolveTemplateForType(args.meetingType);

  if (!template) return { sectionsCreated: 0, itemsCreated: 0 };

  // Strip any existing "1. " or "A. " prefix from the template title — old
  // templates that stored the prefix would otherwise double up with the one
  // the renumber pass adds. Insert order is preserved with distinct
  // placeholder sortOrder values (ties have no defined read order), and the
  // renumber pass at the end derives the real sortOrder/letters from that
  // order — the single mechanism every write path uses, rather than this
  // route computing `toAlpha(j)` on its own.
  let itemsCreated = 0;
  await db.transaction(async (tx) => {
    for (let i = 0; i < template.sections.length; i++) {
      const sec = template.sections[i];
      const [section] = await tx
        .insert(sections)
        .values({
          meetingId: id,
          title: splitTitle(sec.title).name,
          description: sec.description ?? "",
          motion: sec.motion ?? "",
          sortOrder: i,
          isPrivate: sec.isPrivate,
        })
        .returning();

      if (sec.items.length > 0) {
        await tx.insert(agendaItems).values(
          sec.items.map((item, j) => ({
            sectionId: section.id,
            title: splitTitle(item.title).name,
            description: item.description || "",
            recommendedAction: item.recommendedAction || "",
            recommendedActionType: item.recommendedActionType ?? "MOTION",
            sortOrder: j,
            status: "READY_TO_PUBLISH" as const,
            isPrivate: item.isPrivate,
            createdBy,
          }))
        );
        await renumberSectionItems(tx, section.id);
        itemsCreated += sec.items.length;
      }
    }
    await renumberMeetingSections(tx, id);
  });

  return {
    sectionsCreated: template.sections.length,
    itemsCreated,
    templateId: template.id,
    templateName: template.name,
  };
}
