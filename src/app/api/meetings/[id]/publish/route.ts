import { NextRequest, NextResponse, after } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, meetings, sections } from "@/lib/db/schema";
import { and, count, eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { meetingFolderName, renameFile } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { featureEnabled } from "@/lib/features-server";
import { getTenantContext, getTenantPlan } from "@/lib/tenant";
import { freeReleaseDenial } from "@/lib/plan-limits";
import { startBoardPrep } from "@/lib/board-prep";
import { savePublishedAgendaToDrive } from "@/lib/pdf/publish-agenda-artifact";
import { acknowledgePrivacyFlags, loadPrivacyFlags } from "@/lib/attachments/privacy-flags";
import { resolveSettingsActor } from "@/lib/settings-audit-actor";

// POST /api/meetings/[id]/publish (SUPERUSER only)
//
// Publish workflow:
//   1. Rename the meeting's Drive folder to strip the "Draft - " prefix
//   2. Update meeting status to PUBLISHED in the database
//   3. Save the public agenda PDF into that folder — the record of what was
//      posted (docs/published-agenda.md)
//   4. Prepare the board's AI material in the background — attachment and
//      item summaries, the Board Summary, the podcast — for whichever of those
//      the district has switched on (src/ee/workflows/meeting-publish.ts)
//
// Steps 1 and 3 are non-fatal: if Drive fails, the meeting is still marked
// PUBLISHED. A district must be able to post its agenda when Google is having
// a bad morning, and the folder name and the artifact can both be repaired
// afterwards by republishing.
//
// Step 3 runs AFTER the status update on purpose. The PDF must show the agenda
// as published, and `savePublishedAgendaToDrive` re-reads the meeting to build
// it — running first would render a document still marked DRAFT.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;

  // The Publish dialog's Board access switches. The body is optional: a bare
  // POST publishes and shares every piece it generates, as it always has.
  const body = await request.json().catch(() => null);
  const shareInput = body && typeof body === "object" ? (body as { share?: unknown }).share : undefined;
  const share: { summary?: boolean; podcast?: boolean; reviewCall?: boolean } = {};
  if (shareInput !== undefined) {
    if (!shareInput || typeof shareInput !== "object") {
      return NextResponse.json({ error: "share must be an object" }, { status: 400 });
    }
    for (const key of ["summary", "podcast", "reviewCall"] as const) {
      const value = (shareInput as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") {
        return NextResponse.json({ error: `share.${key} must be a boolean` }, { status: 400 });
      }
      share[key] = value;
    }
  }

  // The attachment privacy check's acknowledgement: the ids of the flagged
  // files the publisher looked at in the checklist and chose to post.
  const ackInput = body && typeof body === "object" ? (body as { acknowledgePrivacy?: unknown }).acknowledgePrivacy : undefined;
  if (
    ackInput !== undefined &&
    (!Array.isArray(ackInput) || !ackInput.every((v) => typeof v === "string"))
  ) {
    return NextResponse.json({ error: "acknowledgePrivacy must be an array of attachment ids" }, { status: 400 });
  }
  const acknowledged = new Set((ackInput as string[] | undefined) ?? []);

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: {
      id: true,
      status: true,
      date: true,
      title: true,
      driveFolderId: true,
      publishedAgendaDriveId: true,
      publicRecordAgendaDriveId: true,
      publishedAt: true,
    },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  if (meeting.status !== "DRAFT" && meeting.status !== "REVIEW") {
    return NextResponse.json(
      { error: "Only draft or review meetings can be published" },
      { status: 400 }
    );
  }

  // Every item must be marked Ready. A Draft item on a published agenda is
  // public notice that the item editor still calls unfinished; refuse rather
  // than post it. Checked before the FREE release claim so a refused publish
  // spends nothing.
  const [{ drafts }] = await db
    .select({ drafts: count() })
    .from(agendaItems)
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .where(and(eq(sections.meetingId, id), eq(agendaItems.status, "DRAFT")));
  if (drafts > 0) {
    return NextResponse.json(
      {
        error:
          drafts === 1
            ? "1 item is still in draft. Mark every item Ready before publishing."
            : `${drafts} items are still in draft. Mark every item Ready before publishing.`,
      },
      { status: 409 }
    );
  }

  // The attachment privacy check (beta): a public file that looks like a
  // confidential record about a person — or that could not be checked —
  // stops here until the publisher has acknowledged it in the checklist.
  // Before the FREE release claim below, which must come after every refusal.
  // Acknowledging every flag sent is the only way through; a flag that
  // appeared since the checklist loaded (an upload finishing its check) is
  // refused and shown, not waved through.
  let privacyAckIds: string[] = [];
  if (await featureEnabled("attachmentPrivacyCheckEnabled")) {
    const { flags } = await loadPrivacyFlags(db, meeting.id);
    const unacknowledged = flags.filter((f) => !acknowledged.has(f.attachmentId));
    if (unacknowledged.length > 0) {
      return NextResponse.json(
        {
          error:
            unacknowledged.length === 1
              ? "One attachment needs a look before this meeting is published."
              : `${unacknowledged.length} attachments need a look before this meeting is published.`,
          privacyFlags: unacknowledged,
        },
        { status: 409 }
      );
    }
    privacyAckIds = flags.map((f) => f.attachmentId);
  }

  // FREE's one release: leaving DRAFT is what spends it, so a REVIEW meeting
  // (already released, or from a paid period) publishes freely. Claimed here,
  // after every other refusal and before any side effect, so a refused publish
  // renames no folder and a valid one cannot lose the slot to a 400.
  if (meeting.status === "DRAFT") {
    const denial = await freeReleaseDenial(db, await getTenantPlan(), meeting.id);
    if (denial) return denial;
  }

  // Resolved once and reused below for the artifact save, so the folder
  // rename and the agenda PDF it's renamed alongside always agree on which
  // district's credential is doing the writing.
  const { id: tenantIdForLogo } = await getTenantContext();
  const publishCred = tenantIdForLogo
    ? await credentialForTenant(tenantIdForLogo)
    : PLATFORM_DRIVE;

  if (meeting.driveFolderId) {
    // after() rather than a bare floating promise: on Vercel the function can
    // be frozen the moment the response is sent, which left the folder still
    // prefixed "Draft - " on a meeting that is now posted public notice.
    // Still non-fatal — a stale folder name does not block publishing.
    after(async () => {
      try {
        await renameFile(
          publishCred,
          meeting.driveFolderId!,
          meetingFolderName("PUBLISHED", meeting.date, meeting.title)
        );
      } catch (err) {
        console.error("[/api/meetings/publish] Drive folder rename failed (non-fatal):", err);
      }
    });
  }

  // Recorded only once nothing else can refuse: who looked and published anyway.
  // The real person under impersonation, as the settings audit records it.
  if (privacyAckIds.length > 0) {
    const actor = await resolveSettingsActor(result.user);
    await acknowledgePrivacyFlags(db, privacyAckIds, actor.label ?? result.user.id);
  }

  const [updated] = await db
    .update(meetings)
    // First publication only. This route has no already-published guard, so
    // publishing twice — a typo spotted a minute later, a re-run of the same
    // action — must not move the cutoff the board-visit count measures
    // against; every board member who had already been in would silently drop
    // back to "not since published". A genuinely new publication run starts
    // from null because unpublish clears this.
    .set({
      status: "PUBLISHED",
      publishedAt: meeting.publishedAt ?? new Date(),
      updatedAt: new Date(),
      // Only a "no" is written here; a "yes" is applied by the board-prep run
      // once the piece exists (the podcast cannot be shared before its audio).
      ...(share.summary === false ? { aiSummaryVisibleToBoard: false } : {}),
      ...(share.podcast === false ? { podcastAudioVisibleToBoard: false } : {}),
      ...(share.reviewCall !== undefined ? { phoneBriefingVisibleToBoard: share.reviewCall } : {}),
    })
    .where(eq(meetings.id, id))
    .returning();

  // Awaited rather than fired and forgotten, unlike the rename above: the ids
  // have to be stored, and a caller that gets a 200 should be able to trust
  // the artifacts exist. It swallows its own failures, so this cannot throw.
  const { agendaDriveId, publicRecordAgendaDriveId } = await savePublishedAgendaToDrive(
    id,
    tenantIdForLogo
  );
  const driveIdUpdates: Partial<typeof meetings.$inferInsert> = {};
  if (agendaDriveId && agendaDriveId !== meeting.publishedAgendaDriveId) {
    driveIdUpdates.publishedAgendaDriveId = agendaDriveId;
  }
  if (
    publicRecordAgendaDriveId &&
    publicRecordAgendaDriveId !== meeting.publicRecordAgendaDriveId
  ) {
    driveIdUpdates.publicRecordAgendaDriveId = publicRecordAgendaDriveId;
  }
  if (Object.keys(driveIdUpdates).length > 0) {
    await db.update(meetings).set(driveIdUpdates).where(eq(meetings.id, id));
  }

  // Kick off the background board-prep pipeline for whatever the district has
  // switched on. after() rather than a floating IIFE: the promise used to be
  // abandoned at the `return` below, so on Vercel the workflow could be frozen
  // before `start()` ever enqueued it and the summary silently never ran.
  // after() keeps the function alive for it, the same way generate-minutes does.
  //
  // Every stage only fills gaps (see the workflow), so re-publishing after an
  // unpublish does not regenerate or overwrite anything a person edited.
  const actor = result.user;
  after(async () => {
    // Resolve the context up front and pass it explicitly: this runs after the
    // response and must not depend on ambient request state.
    const { id: tenantId, plan } = await getTenantContext();
    if (!tenantId) {
      console.log(`[publish] Skipping board-prep workflow — no tenant context`);
      return;
    }
    const ctx = { tenantId, plan };
    const [attachmentSummaries, itemSummaries, podcast] = await Promise.all([
      featureEnabled("aiAttachmentSummaryEnabled", ctx),
      featureEnabled("aiItemSummaryEnabled", ctx),
      featureEnabled("aiPodcastEnabled", ctx),
    ]);
    if (!attachmentSummaries && !itemSummaries && !podcast) {
      console.log(`[publish] Skipping board-prep workflow — no AI board material enabled`);
      return;
    }
    try {
      // Tracked by a SUMMARY job row so Notify Board can show progress and
      // keep the summary locked until it is complete (src/lib/board-prep.ts).
      await startBoardPrep(await getTenantDb(tenantId), {
        meetingId: id,
        tenantId,
        actorUserId: actor.id,
        actorLabel: actor.email ?? actor.name ?? actor.id,
        attachmentSummaries,
        itemSummaries,
        podcast,
        shareWithBoard: true,
        shareSummary: share.summary ?? true,
        sharePodcast: share.podcast ?? true,
      });
      console.log(
        `[publish] Board-prep workflow started for ${id} ` +
          `(attachments=${attachmentSummaries} items=${itemSummaries} podcast=${podcast})`
      );
    } catch (err) {
      console.error(`[publish] Failed to start board-prep workflow for ${id}:`, err);
    }
  });

  return NextResponse.json({ data: updated });
}
