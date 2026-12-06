import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { featureEnabled } from "@/lib/features-server";
import { loadPrivacyFlags } from "@/lib/attachments/privacy-flags";

// GET /api/meetings/[id]/privacy-flags (SUPERUSER, like publishing)
//
// The public attachments the privacy check (beta) holds back from publishing,
// for the publish checklist. The publish route applies the same rule
// (loadPrivacyFlags) and is the authority; this only lets the checklist show
// the list before the click instead of after a refusal.
//
// `featureEnabled` rather than `requireFeature`: the checklist asks for every
// district, and "off" is an answer here, not a refusal.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  if (!(await featureEnabled("attachmentPrivacyCheckEnabled"))) {
    return NextResponse.json({ enabled: false, flags: [], unchecked: 0 });
  }

  const db = await getTenantDb();
  const { id } = await params;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true },
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  try {
    const { flags, unchecked } = await loadPrivacyFlags(db, meeting.id);
    return NextResponse.json({ enabled: true, flags, unchecked });
  } catch (err) {
    console.error("[/api/meetings/privacy-flags] failed:", err);
    return NextResponse.json({ error: "Could not load the privacy check" }, { status: 500 });
  }
}
