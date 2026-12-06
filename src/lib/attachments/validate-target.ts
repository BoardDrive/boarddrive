import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections, agendaItems } from "@/lib/db/schema";
import { eq, and, type InferSelectModel } from "drizzle-orm";
import { canAddAttachment } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/lib/api-auth";

export interface AttachmentTarget {
  meeting: InferSelectModel<typeof meetings>;
  section: { id: string; isPrivate: boolean };
  item: InferSelectModel<typeof agendaItems>;
}

/**
 * Validate the meeting → section → item chain an attachment is being added
 * to, including tenant scoping and the caller's permission to attach to the
 * item. Shared by every attachment-creating route so a Drive upload session
 * is never minted (and no bytes are ever ingested) for a target the caller
 * can't write to.
 */
export async function validateAttachmentTarget(
  user: AuthenticatedUser,
  meetingId: string,
  sectionId: string,
  itemId: string
): Promise<AttachmentTarget | { response: NextResponse }> {
  // The three lookups are read together rather than one after another: each
  // is scoped to its parent (section by meeting, item by section), so the
  // chain is still only valid when all three are found. The answers keep
  // their order — meeting, then section, then item.
  const db = await getTenantDb();
  const [meeting, section, item] = await Promise.all([
    db.query.meetings.findFirst({
      where: eq(meetings.id, meetingId),
    }),
    // isPrivate is read so new attachments inherit the section's privacy — a
    // file uploaded to an item in a private section is marked private by
    // default, matching the expectation that private-section content stays
    // hidden from non-admin viewers.
    db.query.sections.findFirst({
      where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
      columns: { id: true, isPrivate: true },
    }),
    db.query.agendaItems.findFirst({
      where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    }),
  ]);
  if (!meeting) {
    return { response: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }
  if (!section) {
    return { response: NextResponse.json({ error: "Section not found" }, { status: 404 }) };
  }
  if (!item) {
    return { response: NextResponse.json({ error: "Item not found" }, { status: 404 }) };
  }
  if (!canAddAttachment(user, item.createdBy)) {
    return { response: NextResponse.json({ error: "Insufficient permissions" }, { status: 403 }) };
  }

  return { meeting, section, item };
}
