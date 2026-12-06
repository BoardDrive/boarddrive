/**
 * Rules a plan imposes outside the capability registry.
 *
 * The capability registry in `features.ts` answers "may this tenant use X" for
 * a boolean toggle, and skips the write for a tenant below the floor rather
 * than 400ing the whole settings batch. That shape does not fit every rule
 * here:
 *
 * - The FREE one-release rule (`freeReleaseDenial`, `freeExportDenial`) is
 *   not a missing capability: a FREE district gets the whole Core editor and
 *   unlimited meetings. What it gets ONCE is a meeting leaving DRAFT — the
 *   first meeting moved to REVIEW or PUBLISHED claims the district's single
 *   release, permanently. See docs/addon-pricing.md §5.
 * - `driveConnectDenial` IS a plan floor (PRO), but connecting a Drive is
 *   something an admin deliberately asked for through a multi-step setup flow
 *   (Shared Drive, service-account share, claim row) — silently skipping the
 *   write the way a capability toggle does would leave them staring at a
 *   folder picker that appeared to work. It fails the whole batch instead.
 *
 * These are validation rules rather than database constraints: they hold
 * exactly where they are called. `free-release-gate.test.ts` lists every route
 * that must call the Free gates, and `drive-connect-gate.test.ts` does the same
 * for Drive.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { meetings, settings } from "@/lib/db/schema";
import { getTenantPlan, getTenantSlug } from "@/lib/tenant";
import { releasedMeetingPhrase, type ReleasedMeetingRef } from "@/lib/released-meeting";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { upgradePath } from "@/lib/billing/upgrade-path";
import { planClears } from "@/lib/features";

/**
 * The tenant setting that names a FREE district's one released meeting.
 *
 * Written once, by `claimFreeRelease`, and never cleared: unpublishing or
 * deleting the meeting does not free the slot, which is what stops one
 * meeting being published, unpublished, re-dated and republished every month.
 * Deliberately NOT in TENANT_WRITABLE_SETTING_KEYS, so a district cannot
 * reset it through Settings. `meetings.publishedAt` cannot stand in for it:
 * unpublishing nulls that column.
 */
export const FREE_RELEASED_MEETING_KEY = "freeReleasedMeetingId";

/**
 * The meeting holding this district's release, or null while it is unused.
 *
 * Read straight from the table rather than through the 60-second settings
 * cache: right after a claim, another instance must not answer from a cached
 * "unused" and let a second meeting through the export gate.
 */
export async function getFreeReleasedMeetingId(db: TenantDatabase): Promise<string | null> {
  const row = await db.query.settings.findFirst({
    where: eq(settings.key, FREE_RELEASED_MEETING_KEY),
    columns: { value: true },
  });
  return row?.value || null;
}

/**
 * The released meeting with what a refusal needs to name it and link to it, or
 * null while the slot is unused (or the meeting has since been deleted — the
 * slot stays spent, but there is nothing to link to).
 */
export async function getFreeReleasedMeeting(db: TenantDatabase): Promise<ReleasedMeetingRef | null> {
  const id = await getFreeReleasedMeetingId(db);
  if (!id) return null;
  const row = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true, title: true, date: true },
  });
  if (!row) return null;
  const slug = await getTenantSlug();
  return { id: row.id, title: row.title, date: row.date, url: `${slug ? `/${slug}` : ""}/meetings/${row.id}/edit` };
}

/**
 * Claim the release for `meetingId`, or report the meeting already holding it.
 *
 * One INSERT with ON CONFLICT DO NOTHING on the unique `settings.key`, then a
 * read: of two concurrent claims for different meetings exactly one row is
 * written, so exactly one wins, with no lock held across the status update.
 * A claim for the meeting that already holds the slot succeeds again.
 */
export async function claimFreeRelease(
  db: TenantDatabase,
  meetingId: string,
): Promise<{ claimed: true } | { claimed: false; heldBy: string }> {
  await db
    .insert(settings)
    .values({ key: FREE_RELEASED_MEETING_KEY, value: meetingId })
    .onConflictDoNothing({ target: settings.key });
  const heldBy = await getFreeReleasedMeetingId(db);
  return heldBy === meetingId ? { claimed: true } : { claimed: false, heldBy: heldBy ?? "" };
}

/** Is this plan bound by the one-release rule? Only FREE. */
function isFreePlan(plan: string | null | undefined): boolean {
  return plan === "FREE";
}

function freeReleaseMessage(released: ReleasedMeetingRef | null): string {
  return (
    "The Free plan includes one released meeting — moved to review or published — " +
    (released
      ? `and your district has used it on ${releasedMeetingPhrase(released)}. `
      : "and your district has used it. ") +
    "Upgrade to publish this one."
  );
}

/**
 * Route gate for the transitions out of DRAFT (publish, move to review),
 * shaped like `requireFeature()`: a 403 to hand straight back, or null.
 *
 *     const denial = await freeReleaseDenial(db, plan, meeting.id);
 *     if (denial) return denial;
 *
 * Claims the slot when it is free, so it must run immediately before the
 * status write and only once the route has decided the transition is valid.
 * Every paid plan returns null without touching the database.
 */
export async function freeReleaseDenial(
  db: TenantDatabase,
  plan: string | null | undefined,
  meetingId: string,
): Promise<NextResponse | null> {
  if (!isFreePlan(plan)) return null;
  const result = await claimFreeRelease(db, meetingId);
  if (result.claimed) return null;
  const released = await getFreeReleasedMeeting(db).catch(() => null);
  return NextResponse.json(
    {
      error: freeReleaseMessage(released),
      code: "free-release-used",
      upgradeUrl: await upgradePath(),
      releasedMeeting: released,
    },
    { status: 403 }
  );
}

/**
 * Route gate for CREATING a meeting outside DRAFT. POST /api/meetings accepts
 * `status: "REVIEW"` (CREATABLE_MEETING_STATUSES), which on FREE would leave
 * DRAFT without ever passing the transition gate — and every later gate keys
 * on DRAFT, so the meeting would publish and export freely. FREE creates
 * drafts only; moving one to review is what claims the release.
 */
export function freeCreateStatusDenial(
  plan: string | null | undefined,
  status: unknown,
): NextResponse | null {
  if (!isFreePlan(plan) || status === undefined || status === null || status === "" || status === "DRAFT") {
    return null;
  }
  return NextResponse.json(
    {
      error:
        "On the Free plan a new meeting starts as a draft. Move it to review or publish it from the editor — that uses your district's one released meeting.",
      code: "free-create-draft-only",
    },
    { status: 403 }
  );
}

function freeExportMessage(released: ReleasedMeetingRef | null): string {
  return released
    ? `On the Free plan, documents can be exported for your released meeting only, which is ${releasedMeetingPhrase(released)}. ` +
        "Upgrade to export this one."
    : "On the Free plan, documents can be exported for your released meeting only. " +
        "Publish this meeting (if your district has not used its release) or upgrade.";
}

/**
 * Route gate for exports — agenda PDFs, packets, the motion sheet, minutes
 * documents. Never claims. A 403 to hand back, or null.
 *
 *     const exportDenial = await freeExportDenial(db, id);
 *     if (exportDenial) return exportDenial;
 *
 * Refuses a DRAFT meeting that is not the district's released meeting. A
 * draft export is the leak: a district could post a PDF of every agenda
 * without ever publishing. A meeting already in REVIEW or PUBLISHED passes —
 * on FREE that is either the released meeting, or one from a paid period (or
 * the seeded example), which is already public notice and must stay
 * printable.
 *
 * Reads the plan and the meeting's status itself, so every export route calls
 * it the same way whatever it loaded. A missing meeting returns null: the
 * route's own lookup answers 404. Paid plans cost no query.
 */
export async function freeExportDenial(
  db: TenantDatabase,
  meetingId: string,
): Promise<NextResponse | null> {
  if (!isFreePlan(await getTenantPlan())) return null;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { status: true },
  });
  if (!meeting || meeting.status !== "DRAFT") return null;
  if ((await getFreeReleasedMeetingId(db)) === meetingId) return null;
  const released = await getFreeReleasedMeeting(db).catch(() => null);
  return NextResponse.json(
    {
      error: freeExportMessage(released),
      code: "free-export-unreleased",
      upgradeUrl: await upgradePath(),
      releasedMeeting: released,
    },
    { status: 403 }
  );
}

/**
 * May this district point at a Google Shared Drive of its own?
 *
 * Pro only. Uploads themselves are NOT what this refuses — a district on any
 * plan still attaches files to agenda items; what only Pro gets is its own
 * Drive wired into the product, with the setup, the service-account share and
 * the claim row that implies.
 *
 * `planClears(plan, "PRO")` directly rather than `proEnabled()` from
 * config.ts, only because that helper's parameter type is narrower (`Plan`)
 * than this function's (`string | null | undefined`) — same table
 * (`PLANS_CLEARING.PRO` in features.ts), same answer: an ENTERPRISE tenant
 * does NOT clear this floor either (see CLAUDE.md), matching every other
 * direct-plan check in this codebase.
 *
 * Called only where `driveRootFolderId` actually CHANGES, so a district that
 * somehow holds a stored value can still save its district name and meeting
 * defaults. That matters because the settings page saves every field in one
 * batch, and a refusal here fails the whole batch by design: unlike a
 * capability toggle, connecting a Drive is something the admin deliberately
 * asked for, and silently dropping it would leave them staring at a folder
 * picker that appeared to work.
 */
export async function driveConnectDenial(
  plan: string | null | undefined
): Promise<NextResponse | null> {
  if (planClears(plan, "PRO")) return null;
  return NextResponse.json(
    {
      error:
        "Connecting your own Google Shared Drive is part of the paid plan. " +
        "Files you attach are stored for you — upgrade your plan to keep them in a Drive you control.",
      code: "plan-no-drive",
      upgradeUrl: await upgradePath(),
    },
    { status: 403 }
  );
}
