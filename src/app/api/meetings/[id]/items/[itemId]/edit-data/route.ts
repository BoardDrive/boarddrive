import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getMeetingForItemEditor } from "@/lib/db/queries";
import { getAuthUser } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { getTenantSetting, getPlatformSetting, getPlatformSettings } from "@/lib/settings";
import { getToolsVisibilityConfig } from "@/lib/tools-config";
import { driveCredentialAvailable } from "@/lib/google/drive-credential";
import { getFileWritesTo } from "@/lib/storage/writes-to";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { resolveFeature } from "@/lib/features-server";
import { AI_REVIEW_ROLES, canCreateItem, AGENDA_EDITOR_ROLES } from "@/lib/permissions";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import type { AgendaItem, MeetingStatus, Role } from "@/lib/types";
import type { QuickNavSection } from "@/app/(app)/meetings/[id]/items/agenda-quick-nav";
import { warmHead } from "@/lib/warm-head";

// Roles allowed into the item editor — mirrors EDITOR_ROLES in
// src/app/meetings/[id]/items/[itemId]/page.tsx so warm (prefetched) and cold
// loads resolve to identical data and identical access rules.
const EDITOR_ROLES = AGENDA_EDITOR_ROLES;

// Roles the AI reviews' own routes admit — superusers only. Kept separate
// rather than reusing EDITOR_ROLES: reaching the item editor and being allowed
// to read a review are different questions, and collapsing them would hand
// ADMIN and STAFF a tab that 403s.
const REVIEW_ROLES: readonly Role[] = AI_REVIEW_ROLES;

export type ItemEditData = {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  /** For the public-release countdown on the published notice. */
  meetingTime: string;
  meetingStatus: MeetingStatus;
  sectionId: string;
  sectionIsPrivate: boolean;
  sections: { id: string; title: string }[];
  quickNavSections: QuickNavSection[];
  /** This user may open Quality Review (capability + role). Shown even
   *  before a review has been run for this meeting. */
  qualityReviewAvailable: boolean;
  item: AgendaItem;
  createdByName: string;
  createdByImage: string | null;
  aiItemSummaryEnabled: boolean;
  aiTargetedReviewEnabled: boolean;
  aiReviewWritingEnabled: boolean;
  googleDriveConfigured: boolean;
  drivePickerConfig: { pickerApiKey: string; appId: string } | null;
  /** Server-resolved — lets the upload buttons below skip their own client fetch. */
  tenantId: string | null;
  fileWritesTo: "hosted" | "drive";
  hostedStorageConfigured: boolean;
  driveUploadsEnabled: boolean;
};

// Answers <ReturnWarmup />'s warm-up without running GET (src/lib/warm-head.ts).
export const HEAD = warmHead;

/**
 * GET /api/meetings/[id]/items/[itemId]/edit-data
 *
 * Returns everything the item editor hydrates from in one round trip, so the
 * hover-prefetched dashboard → agenda editor → item editor path never waits on
 * a serverless render. The item editor page itself is a static client shell
 * that does no server work — this route is also where its access rule is
 * enforced.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; itemId: string }> },
) {
  const { id, itemId } = await params;
  // getAuthUser, not auth(): the JWT's role claim is only refreshed every
  // ROLE_REFRESH_TTL_MS, so gating on it would keep the editor open to a user
  // demoted or deleted up to an hour ago. This re-reads the row from the
  // tenant database on every call and returns null once membership is gone.
  const user = await getAuthUser();

  if (!user || !EDITOR_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let tenantId: string | null = null;
  try {
    tenantId = await getTenantId();
  } catch {
    // no tenant context
  }
  const plan = await getTenantPlan().catch(() => "DEFAULT" as const);

  // The meeting lookup and the tools/settings block are independent — run
  // them concurrently so this response costs one DB round-trip's latency
  // instead of stacking the settings reads behind the meeting graph.
  const [loaded, toolsAndDrive] = await Promise.all([
    getMeetingForItemEditor(id, itemId, user).catch((err): null => {
      // 404 below rather than substituting demo fixtures — a lookup failure
      // (typically a missing tenant context) must not feed fabricated agenda
      // content into the item editor.
      console.error(
        "[/api/meetings/[id]/items/[itemId]/edit-data] meeting lookup failed:",
        err,
      );
      return null;
    }),
    Promise.all([
      // user.email drives the quick-nav beta's tester allowlist. Without it
      // that flag fails closed whenever a district has named testers, and the
      // drawer would never appear for the very people it was turned on for.
      getToolsVisibilityConfig(tenantId, plan, user.email, id),
      // One control-DB read for both Picker keys rather than one apiece.
      getPlatformSettings(["googlePickerApiKey", "googleAppId"]),
      // A district on its own service account has no platform key — checking
      // the platform setting here would hide its upload UI without any error.
      driveCredentialAvailable(tenantId),
      tenantId
        ? getTenantSetting("driveRootFolderId", tenantId)
        : getPlatformSetting("driveRootFolderId"),
      // Resolved server-side (same fields /api/config/public would answer
      // with) so the upload buttons in the toolbar can render on first paint
      // instead of waiting on a client fetch — see FileUpload/DrivePickerUpload.
      tenantId ? getFileWritesTo(tenantId) : Promise.resolve("hosted" as const),
      resolveFeature("driveUploadsEnabled", { tenantId, plan }),
    ]),
  ]);

  if (!loaded) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }
  // The query returns the target item separately: after its projection, this is
  // the only place a full item exists — every other item in the graph is a
  // title. `item` is null for an id that does not exist here, and for one the
  // privacy filtering removed for this user; both answer 404 below, as before.
  const { meeting, item, sectionId, sectionIsPrivate } = loaded;

  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // Creator-name lookup depends on the item we just found, so it has to
  // happen after the meeting resolves — the one sequential phase left.
  let createdByName = "";
  let createdByImage: string | null = null;
  if (item.createdBy) {
    try {
      const db = await getTenantDb();
      const creator = await db.query.users.findFirst({
        where: eq(users.id, item.createdBy),
        columns: { name: true, image: true },
      });
      createdByName = creator?.name ?? "";
      createdByImage = creator?.image ?? null;
    } catch {
      // Ignore if DB lookup fails
    }
  }

  const sectionList = meeting.sections.map((s) => ({ id: s.id, title: s.title }));
  // The quick-nav drawer's list. Built from the `meeting` already read above,
  // so this costs nothing beyond the mapping — and it carries
  // only what a list of titles renders. Deliberately not the item's status or
  // privacy: the drawer shows neither, and a payload that carries what nothing
  // draws is how a navigation list quietly grows into a second agenda page.
  // Publishing freezes the agenda's structure, so nothing may be added to any
  // section — resolved once rather than per section.
  const structureFrozen = isNoticeFrozen(meeting.status);
  const quickNavSections: QuickNavSection[] = meeting.sections.map((s) => ({
    id: s.id,
    title: s.title,
    isPrivate: s.isPrivate,
    // Decided here because this is where the section's privacy is known. The
    // POST route enforces both rules regardless; answering the question in the
    // payload is what stops the drawer offering a + that would be refused.
    canAddItem: !structureFrozen && canCreateItem(user, s.isPrivate),
    items: s.items.map((i) => ({ id: i.id, title: i.title })),
  }));

  const [
    tools,
    platformKeys,
    hasDriveCredential,
    driveRootFolderId,
    fileWritesTo,
    driveUploadsState,
  ] = toolsAndDrive;
  const googlePickerApiKey = platformKeys.googlePickerApiKey;
  const googleAppId = platformKeys.googleAppId;
  const googleDriveConfigured = !!(hasDriveCredential && driveRootFolderId);
  // Picker keys only — deliberately NOT gated on googleDriveConfigured, which
  // describes the district Shared Drive (a write target). The Picker reads from
  // the signed-in user's own Drive, so it runs for a hosted district too;
  // whether the tile shows at all is isDrivePickerVisible's call.
  const drivePickerConfig =
    googlePickerApiKey && googleAppId
      ? { pickerApiKey: googlePickerApiKey, appId: googleAppId }
      : null;

  const data: ItemEditData = {
    meetingId: id,
    meetingTitle: meeting.title,
    meetingDate: meeting.date,
    meetingTime: meeting.time ?? "",
    meetingStatus: meeting.status,
    sectionId,
    sectionIsPrivate,
    sections: sectionList,
    quickNavSections,
    // Same two conditions the review's own routes apply: the district has
    // the capability, and this user is one of the roles those routes admit
    // (STAFF is not). Answered here so the tab is never offered to someone
    // the panel would refuse. Shown even before a review has been run.
    qualityReviewAvailable:
      tools.aiMeetingFeedbackEnabled && REVIEW_ROLES.includes(user.role),
    item,
    createdByName,
    createdByImage,
    aiItemSummaryEnabled: tools.aiItemSummaryEnabled,
    aiTargetedReviewEnabled: tools.aiTargetedReviewEnabled,
    aiReviewWritingEnabled: tools.aiReviewWritingEnabled,
    googleDriveConfigured,
    drivePickerConfig,
    tenantId,
    fileWritesTo,
    hostedStorageConfigured: tenantId ? await tenantHostedStorageAvailable(tenantId) : false,
    driveUploadsEnabled: driveUploadsState.enabled,
  };

  return NextResponse.json({ data });
}
