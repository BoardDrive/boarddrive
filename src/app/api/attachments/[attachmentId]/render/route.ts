import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import type { Role } from "@/lib/types";
import { HTML_PASTE_MIME } from "@/lib/types";
import { htmlPasteContentSecurityPolicy } from "@/lib/html-paste";
import {
  canViewItem,
  canViewPrivateAttachmentForItem,
} from "@/lib/permissions";
import { meetingAccessDenied } from "@/lib/db/queries";

// Roles permitted to view HTML paste attachments. Pastes are board-only by
// design — STAFF, PUBLIC, and unauthenticated users never see them, even if
// the attachment's isPrivate flag is somehow false.
const ALLOWED_ROLES: ReadonlyArray<Role> = [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
];

export async function GET(
  request: Request,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const { attachmentId } = await params;

  // Defense-in-depth: this HTML is only meant to be loaded inside the app's
  // sandboxed iframe (Sec-Fetch-Dest: iframe). A direct top-level navigation
  // (address bar, link click) sends "document" — reject it so the inline
  // scripts never get a chance to run as a top-level page. The CSP `sandbox`
  // directive is the primary control for browsers that omit this header.
  const dest = request.headers.get("sec-fetch-dest");
  if (dest === "document") {
    return new NextResponse("Not found", { status: 404 });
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

  if (!attachment || attachment.mimeType !== HTML_PASTE_MIME || !attachment.htmlContent) {
    return new NextResponse("Not found", { status: 404 });
  }

  const meeting = attachment.agendaItem.section.meeting;
  const sectionIsPrivate = attachment.agendaItem.section.isPrivate;
  const itemIsPrivate = attachment.agendaItem.isPrivate;
  const isPrivateContent =
    attachment.isPrivate || itemIsPrivate || sectionIsPrivate;

  const user = await getAuthUser();
  if (!user || !ALLOWED_ROLES.includes(user.role)) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (await meetingAccessDenied(meeting, user)) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (
    !canViewItem(
      user,
      { createdBy: attachment.agendaItem.createdBy },
      meeting.status
    )
  ) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (
    isPrivateContent &&
    !canViewPrivateAttachmentForItem(user, {
      itemCreatedBy: attachment.agendaItem.createdBy,
      itemIsPrivate,
      sectionIsPrivate,
      meetingStatus: meeting.status,
    })
  ) {
    return new NextResponse("Not found", { status: 404 });
  }

  return new NextResponse(attachment.htmlContent, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": htmlPasteContentSecurityPolicy(),
      // Stop the response from being framed by anything other than this app.
      "X-Frame-Options": "SAMEORIGIN",
      // Don't leak referrer to the CDNs the iframe loads scripts/fonts from.
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      // The global header rule skips this route (next.config.ts), so carry
      // its Permissions-Policy here.
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      // Pastes are user-specific and access-gated — never cache.
      "Cache-Control": "private, no-store",
    },
  });
}
