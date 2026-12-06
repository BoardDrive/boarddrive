import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { requireRole } from "@/lib/api-auth";
import { getBoardRoster, meetingStarAssignments, resolveVotesLastMemberId } from "@/lib/board-roster";
import { getTenantId } from "@/lib/tenant";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/members/board — board members and board presidents for the current
// tenant, plus the member who votes last (never gets the ★ in motion tables).
//
// With ?meetingId=, also that meeting's ★ assignments, so the minutes editors
// can lay out each vote in the same calling order the printed motion tracker
// and Minutes Mode use.
export async function GET(request: NextRequest) {
  const result = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in result) return result.response;

  const db = await getTenantDb();

  const members = await getBoardRoster(db);
  const votesLastMemberId = await resolveVotesLastMemberId(members, await getTenantId());

  const meetingId = request.nextUrl.searchParams.get("meetingId");
  if (meetingId !== null && !UUID_RE.test(meetingId)) {
    return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  }
  const assignments = meetingId
    ? await meetingStarAssignments(db, meetingId, members, votesLastMemberId)
    : null;

  return NextResponse.json({ members, votesLastMemberId, assignments });
}
