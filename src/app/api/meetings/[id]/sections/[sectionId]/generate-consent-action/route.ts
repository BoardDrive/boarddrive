import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sections, agendaItems } from "@/lib/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { generateConsentAction, trackAiDispatch } from "@/ee";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { canOverrideAiConsent } from "@/lib/permissions";
import { recordDisclosure } from "@/lib/disclosure-log";
import { aiVisibleItems, recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import { consentMotionToHtml } from "@/lib/consent-motion";

export const maxDuration = 60;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("aiConsentActionEnabled");
  if (gate) return gate;

  // Charge this district's daily AI allowance. After the auth, plan, and
  // capability gates above so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;
  const db = await getTenantDb();

  const { id, sectionId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;

  // Verify section exists, belongs to the meeting, and is a consent section
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
  });

  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // A consent section is public by design, but nothing enforced that — running
  // this on a closed section shipped its items to the vendor. Private items are
  // dropped from the model input, and a private *section* additionally needs
  // the administrator override that closed-session AI processing always needs.
  // Whichever row records this send — the override row on a closed-session
  // section, the ai_sent row otherwise — is the one that gets the model
  // stamped on it below. Both describe the same disclosure.
  let disclosureRowId: string | null = null;
  if (section.isPrivate) {
    if (!canOverrideAiConsent(auth.user)) {
      return NextResponse.json(
        {
          error:
            "AI processing of a closed-session section requires an administrator override.",
        },
        { status: 403 }
      );
    }
    disclosureRowId = await recordDisclosure({
      meetingId: id,
      event: "consent_override",
      aiConsent: true,
      actorUserId: auth.user.id,
      actorLabel: auth.user.email ?? auth.user.name ?? auth.user.id,
      overrideByUserId: auth.user.id,
      wasPrivate: true,
      detail: "Consent action generated on a closed-session section",
    });
  }

  // Fetch the section's items, minus any flagged private.
  const items = aiVisibleItems(
    await db.query.agendaItems.findMany({
      where: eq(agendaItems.sectionId, sectionId),
      orderBy: [asc(agendaItems.sortOrder)],
    })
  );

  if (items.length === 0) {
    return NextResponse.json(
      { error: "No items in this consent section to generate from" },
      { status: 400 }
    );
  }

  if (!section.isPrivate) {
    disclosureRowId = await recordAiSend({
      meetingId: id,
      actorUserId: auth.user.id,
      actorLabel: auth.user.email ?? auth.user.name ?? auth.user.id,
      detail: "Consent action generated from public agenda content",
    });
  }

  const motion = await trackAiDispatch(
    () =>
      generateConsentAction(
        items.map((item) => ({
          title: item.title,
          recommendedAction: item.recommendedAction,
        }))
      ) as Promise<string | null>,
    (dispatch) => stampAiSend(disclosureRowId, dispatch)
  );

  if (!motion) {
    return NextResponse.json(
      { error: "Failed to generate consent action" },
      { status: 500 }
    );
  }

  // The lead-in becomes a paragraph and each item a bullet, rebuilt from plain
  // text so markup the model emits is never shown as text or trusted as HTML.
  const motionHtml = consentMotionToHtml(motion);

  // Update the section's motion with the generated consent motion
  await db
    .update(sections)
    .set({ motion: motionHtml, updatedAt: new Date() })
    .where(and(eq(sections.id, sectionId), eq(sections.meetingId, id)));

  return NextResponse.json({ data: { description: motionHtml } });
}

