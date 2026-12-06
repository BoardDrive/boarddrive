import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, sections } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { canEditItem, canOverrideAiConsent } from "@/lib/permissions";
import { recordDisclosure } from "@/lib/disclosure-log";
import { recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import { reviewWriting, trackAiDispatch } from "@/ee";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";

export const maxDuration = 60;

// POST …/items/[itemId]/review-writing
//
// The text comes from the client (it is what is on screen, saved or not), but
// what the item IS — which meeting, which section, whether either is closed
// session — comes from the database. Trusting the client for that let a
// closed-session item's prose reach the vendor with no override and no log.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const auth = await requireRole("SUPERUSER", "ADMIN", "STAFF");
  if ("response" in auth) return auth.response;
  const db = await getTenantDb();

  const gate = await requireFeature("aiReviewWritingEnabled");
  if (gate) return gate;

  const { id: meetingId, sectionId, itemId } = await params;

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, createdBy: true, isPrivate: true },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // STAFF reach this route for their own items only, same as the editor.
  if (!canEditItem(auth.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const title = typeof body.title === "string" ? body.title : "";
  const description = typeof body.description === "string" ? body.description : "";
  const recommendedAction =
    typeof body.recommendedAction === "string" ? body.recommendedAction : "";

  if (!title && !description && !recommendedAction) {
    return NextResponse.json({ data: { suggestions: [] } });
  }

  // Closed-session prose is about to leave for the AI vendor: it needs an
  // administrator's override, and the override is logged — the same rule as
  // the item summary. Checked before the quota so a refusal never spends it.
  const actorLabel = auth.user.email ?? auth.user.name ?? auth.user.id;
  let disclosureRowId: string | null;
  if (section.isPrivate || item.isPrivate) {
    if (!canOverrideAiConsent(auth.user)) {
      return NextResponse.json(
        {
          error:
            "AI processing of closed-session agenda items requires an administrator override.",
        },
        { status: 403 }
      );
    }
  }

  // Charge this district's daily AI allowance. After the auth, capability and
  // privacy gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;

  if (section.isPrivate || item.isPrivate) {
    disclosureRowId = await recordDisclosure({
      meetingId,
      agendaItemId: itemId,
      event: "consent_override",
      aiConsent: true,
      actorUserId: auth.user.id,
      actorLabel,
      overrideByUserId: auth.user.id,
      wasPrivate: true,
      detail: "AI writing review run on closed-session content",
    });
  } else {
    disclosureRowId = await recordAiSend({
      meetingId,
      agendaItemId: itemId,
      actorUserId: auth.user.id,
      actorLabel,
      detail: "AI writing review run on agenda item text",
    });
  }

  try {
    // Stamped in a finally, not after a success: the row was written before the
    // send, and a review that reached the vendor and then failed disclosed the
    // text just the same.
    const suggestions = await trackAiDispatch(
      () => reviewWriting({ title, description, recommendedAction }),
      (dispatch) => stampAiSend(disclosureRowId, dispatch)
    );
    return NextResponse.json({ data: { suggestions } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/.../review-writing] AI error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
