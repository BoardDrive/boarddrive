import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { canViewItem, canViewPrivateAttachmentForItem } from "@/lib/permissions";
import { getReviewPreviewAudience, hideAiForViewer, meetingHiddenFromViewer } from "@/lib/db/queries";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const { attachmentId } = await params;

  // Membership IS the existence of the caller's users row in this tenant's
  // database — getAuthUser enforces it and resolves the tenant-scoped role.
  const scopedUser = await getAuthUser();
  if (!scopedUser) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const db = await getTenantDb();
  const attachment = await db.query.attachments.findFirst({
    where: eq(attachments.id, attachmentId),
    with: {
      agendaItem: {
        with: {
          section: {
            with: {
              meeting: true,
            },
          },
        },
      },
    },
  });

  if (!attachment) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const meeting = attachment.agendaItem.section.meeting;

  const isPrivateContent =
    attachment.isPrivate ||
    attachment.agendaItem.isPrivate ||
    attachment.agendaItem.section.isPrivate;

  // Status gate (DRAFT/REVIEW/READER), mirroring the attachment file route.
  if (meetingHiddenFromViewer(meeting.status, scopedUser, await getReviewPreviewAudience())) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    !canViewItem(
      scopedUser,
      { createdBy: attachment.agendaItem.createdBy },
      meeting.status
    )
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (
    isPrivateContent &&
    !canViewPrivateAttachmentForItem(scopedUser, {
      itemCreatedBy: attachment.agendaItem.createdBy,
      itemIsPrivate: attachment.agendaItem.isPrivate,
      sectionIsPrivate: attachment.agendaItem.section.isPrivate,
      meetingStatus: meeting.status,
    })
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // The same AI rule the viewer payload applies (READER, and STAFF on a
  // published meeting, never see AI content). Answered as "no summary" rather
  // than 404 so the document viewer and the summary poll behave exactly as
  // they do for a file that has none. Without this, those roles read every
  // summary the viewer hides from them by calling this route with the
  // attachment ids that payload already hands them.
  if (hideAiForViewer(scopedUser, meeting.status)) {
    return NextResponse.json({ aiSummary: null });
  }

  return NextResponse.json({ aiSummary: attachment.aiSummary ?? null });
}
