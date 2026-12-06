/**
 * May this viewer open this attachment?
 *
 * The one answer for every route that hands out an attachment's bytes or reads
 * them on a person's behalf — the file route (`/api/attachments/[id]/file`)
 * and "Ask this document" (`/api/attachments/[id]/ask`). It used to live
 * inline in the file route; a second copy would be free to drift, and a drift
 * here is a person reading a file they were never shown.
 *
 * Fails closed: a status nothing below anticipates counts as unpublished, and
 * any doubt is a refusal. Callers answer a refusal with 404, never 403, so an
 * attachment id cannot be probed for existence.
 */
import type { AuthenticatedUser } from "@/lib/api-auth";
import { meetingAccessDenied } from "@/lib/db/queries";
import { canViewItem, canViewPrivateAttachmentForItem } from "@/lib/permissions";

type MeetingRef = Parameters<typeof meetingAccessDenied>[0];

/** The attachment's own privacy and the chain above it — nothing else. */
interface AttachmentAccessFacts {
  isPrivate: boolean;
  itemIsPrivate: boolean;
  itemCreatedBy: string | null;
  sectionIsPrivate: boolean;
  meeting: MeetingRef;
}

/** Private itself, or inside a private item or section. */
export function isPrivateAttachment(facts: AttachmentAccessFacts): boolean {
  return facts.isPrivate || facts.itemIsPrivate || facts.sectionIsPrivate;
}

export async function attachmentAccessDenied(
  facts: AttachmentAccessFacts,
  viewer: AuthenticatedUser | null
): Promise<boolean> {
  const { meeting } = facts;

  // Even "public" content is only public if the meeting itself is reachable by
  // this caller: a district can require sign-in for agendas entirely (the
  // public archive mode), and a PUBLISHED meeting can still be embargoed until
  // N hours before it starts.
  if (await meetingAccessDenied(meeting, viewer)) return true;

  // Anything but PUBLISHED, so a status this list forgot fails closed.
  const isUnpublished = meeting.status !== "PUBLISHED";
  const isPrivateContent = isPrivateAttachment(facts);
  // Public content (PUBLISHED, non-private) is readable without auth.
  if (!isUnpublished && !isPrivateContent) return false;

  // Anything else requires a member of this tenant (a users row in its
  // database) or a PLATFORM_ADMIN — getAuthUser enforces both.
  if (!viewer) return true;
  // STAFF on non-PUBLISHED meetings can only reach items they created.
  if (!canViewItem(viewer, { createdBy: facts.itemCreatedBy }, meeting.status)) return true;
  if (
    isPrivateContent &&
    !canViewPrivateAttachmentForItem(viewer, {
      itemCreatedBy: facts.itemCreatedBy,
      itemIsPrivate: facts.itemIsPrivate,
      sectionIsPrivate: facts.sectionIsPrivate,
      meetingStatus: meeting.status,
    })
  ) {
    return true;
  }
  return false;
}
