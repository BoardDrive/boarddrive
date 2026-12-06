import { NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/api-auth";
import { getMeetingViewerRemainingSections, stripHtmlContent } from "@/lib/db/queries";
import type { Role } from "@/lib/types";

// GET /api/meetings/[id]/viewer-sections?exclude=<sectionId>
// Returns the remaining agenda sections (full items + attachments) after the
// first section was server-rendered on the viewer page.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const exclude = request.nextUrl.searchParams.get("exclude");
  if (!exclude || typeof exclude !== "string" || exclude.length === 0) {
    return NextResponse.json({ error: "exclude query param required" }, { status: 400 });
  }

  const sessionUser = await getAuthUser();
  const user = sessionUser
    ? { id: sessionUser.id, role: sessionUser.role as Role }
    : null;

  const sections = await getMeetingViewerRemainingSections(id, exclude, user);
  if (!sections) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const payload = stripHtmlContent({ sections });
  return NextResponse.json({ sections: payload.sections });
}
