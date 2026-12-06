import { NextRequest, NextResponse } from "next/server";
import { isBrandLogoUrl } from "@/lib/brand-logo";
import { readJson } from "@/lib/api-helpers";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { settings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { resolveSettingsActor } from "@/lib/settings-audit-actor";
import { writeTenantSettings } from "@/lib/settings-audit-server";
import {
  clearSettingsCache,
  forgetTenantSettings,
  TENANT_WRITABLE_SETTING_KEYS,
  validateTenantSettingValue,
} from "@/lib/settings";
import { clearAuthCache } from "@/lib/google/credentials";
import { isFeatureWritable, getFeatureSpec, isFeatureName } from "@/lib/features";
import { alignPublicArchiveKeys } from "@/lib/public-archive";
import { driveConnectDenial } from "@/lib/plan-limits";
import { describeDriveLocation, DriveNotConfiguredError, type DriveLocation } from "@/lib/google/drive";
import { setupCredentialForTenant, driveShareEmailFor } from "@/lib/google/drive-credential";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { buildSettingsSnapshot } from "@/lib/settings-bootstrap";
import { checkDriveAvailability, claimDrive } from "@/lib/db/drive-claims";
import { setFileWritesTo } from "@/lib/storage/writes-to";
import type { FileWritesTo } from "@/lib/storage/types";
import { warmHead } from "@/lib/warm-head";

/**
 * Machine-readable tag on a driveRootFolderId rejection, alongside the
 * human-readable `error` string. The Drive folder picker's auto-save modal
 * uses this to decide whether "share this email" is the fix (needs-share),
 * or something else is (my-drive, claimed, drive-not-configured) — string-
 * matching `error` would silently break the moment either message's wording
 * changes.
 */
type DriveErrorCode = "needs-share" | "my-drive" | "claimed" | "drive-not-configured" | "transient";

// A root-folder save can land seconds after POST /api/drive/share-folder
// minted or newly granted this tenant's own service account, and
// describeDriveLocation() rides out up to ~35s of IAM propagation before
// giving up — see its retry loop in src/lib/google/drive.ts. Matches the
// maxDuration already set on that share-folder route for the same reason.
export const maxDuration = 60;

// Answers <ReturnWarmup />'s warm-up without running GET (src/lib/warm-head.ts).
export const HEAD = warmHead;

// GET /api/settings - Returns all settings as a key-value object (ADMIN only)
//
// The settings pages no longer wait on this to paint: their server components
// seed the same snapshot via loadSettingsSnapshot(). This stays the fallback
// (and the retry) for a render that could not produce one, so the body of both
// lives in buildSettingsSnapshot() and cannot drift.
export async function GET() {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const data = await buildSettingsSnapshot(db);

  return NextResponse.json({ data });
}

// PUT /api/settings - Update settings (ADMIN only)
export async function PUT(request: NextRequest) {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  let db: TenantDatabase;
  try {
    db = await getTenantDb();
  } catch {
    return NextResponse.json(
      { error: "No tenant context — navigate to your tenant's /{slug}/admin/settings URL to save." },
      { status: 400 }
    );
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const plan = await getTenantPlan();

  const entries = alignPublicArchiveKeys(
    (Object.entries(body) as [string, string][]).filter(
      // The client shows the logo through its /api/config/brand-logo URL (see
      // src/lib/brand-logo.ts). A form seeded from that and saved back sends
      // the URL, which means "unchanged" — never something to store over the
      // image itself.
      ([key, value]) => !(key === "brandLogo" && isBrandLogoUrl(String(value))),
    ),
  );

  // Reject any key outside the tenant-writable allowlist so a SUPERUSER can't
  // write arbitrary keys into their settings table, and validate per-key value
  // shapes (e.g. driveRootFolderId format). Fail the whole batch loudly rather
  // than silently dropping keys — the admin UI only ever sends allowlisted keys.
  for (const [key, value] of entries) {
    if (!TENANT_WRITABLE_SETTING_KEYS.has(key)) {
      return NextResponse.json(
        { error: `Setting "${key}" is not writable through this endpoint` },
        { status: 400 }
      );
    }
    const validationError = validateTenantSettingValue(key, String(value));
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }
  }

  // Pro-only capability toggles are skipped, not rejected, for a DEFAULT
  // tenant. The settings page saves every field it manages in one batch, so a
  // 403 here would make the whole page unsaveable on a DEFAULT district —
  // including unrelated fields like the district name.
  //
  // Skipping is safe because this is defence in depth, not the boundary:
  // resolveFeature() answers `enabled: visible && !locked`, so a stored `true`
  // on a Pro-only key grants a DEFAULT tenant nothing. Dropping the write also
  // stops a district from silently inheriting choices it made while locked if
  // it later upgrades. The skipped keys come back in the response rather than
  // vanishing quietly.
  const writable = entries.filter(([key]) => isFeatureWritable(key, plan));
  const skipped = entries
    .filter(([key]) => !isFeatureWritable(key, plan))
    .map(([key]) => (isFeatureName(key) ? getFeatureSpec(key).label : key));

  // The Root Folder field writes here, so the wizard's claim check has to be
  // repeated on this path — otherwise typing another district's folder ID into
  // the settings input walks straight around it. Resolved to the enclosing
  // Shared Drive, since claims are per-drive.
  const rootFolderEntry = entries.find(([key]) => key === "driveRootFolderId");
  const rootFolderId = rootFolderEntry ? String(rootFolderEntry[1]).trim() : null;
  let claimTarget: { sharedDriveId: string; folderId: string; tenantId: string } | null = null;

  /**
   * Where files go after this save, when connecting or disconnecting a folder
   * changes the answer.
   *
   * Connecting a Drive folder USED to leave writes alone, so that connecting
   * one could not silently move a district's files. The control that then let
   * them choose — File storage, with its Move to Google Drive action — was
   * removed, which left connecting a folder doing nothing observable at all:
   * every upload still went to hosted storage, and on a deployment without
   * hosted storage configured the upload button simply sat there disabled.
   *
   * So connecting now means what a district reading "Sync Google to
   * BoardDrive" would assume it means: new files go to the folder they just
   * connected. Files already in hosted storage stay where they are and keep
   * working — moving those is still the explicit action, in FileStoragePanel.
   *
   * Clearing the folder is the same promise backwards, and has to be handled
   * here too: writes cannot keep pointing at a Drive that is no longer
   * configured.
   */
  let writesToAfterSave: { tenantId: string; value: FileWritesTo } | null = null;

  // Disconnecting: the folder key was sent empty over a stored one. Nothing to
  // validate — there is no folder to reach — but writes have to come back to
  // hosted storage, or every upload would aim at a Drive this district is no
  // longer configured for.
  if (rootFolderEntry && !rootFolderId) {
    const storedRoot = await db.query.settings.findFirst({
      where: eq(settings.key, "driveRootFolderId"),
    });
    if (storedRoot?.value) {
      const tenantId = await getTenantId().catch(() => null);
      if (tenantId) writesToAfterSave = { tenantId, value: "hosted" };
    }
  }

  // Only re-validated when the value actually CHANGES. A district whose stored
  // root predates this check should still be able to save its district name,
  // so an unchanged value is left alone rather than failing every later save.
  if (rootFolderId) {
    const storedRoot = await db.query.settings.findFirst({
      where: eq(settings.key, "driveRootFolderId"),
    });

    if ((storedRoot?.value ?? "") !== rootFolderId) {
      // FREE districts do not get a Shared Drive of their own. Inside the
      // "value actually changed" branch on purpose: only an attempt to CONNECT
      // one is refused, so an unchanged stored value never blocks a district
      // from saving its name or meeting defaults on the same batch.
      const planDenial = await driveConnectDenial(plan);
      if (planDenial) return planDenial;

      const tenantId = await getTenantId();
      if (!tenantId) {
        return NextResponse.json(
          { error: "No tenant context — navigate to your tenant's /{slug}/admin/settings URL to save." },
          { status: 400 }
        );
      }

      // Four outcomes, and only one may fall through to a write:
      //
      //   throws        — Drive is unreachable, so whose drive this is cannot
      //                   be established. Saving would store an unverified root.
      //   not-visible   — the folder exists for the admin who chose it but not
      //                   for the service account. Almost always a Shared Drive
      //                   nobody has shared with us yet, which is the normal
      //                   state of affairs when someone picks a folder before
      //                   doing the sharing step.
      //   my-drive      — already a broken configuration (service accounts have
      //                   no My Drive quota, so uploads fail with a
      //                   storage-quota error) and an unclaimable one, because
      //                   claims are keyed on the enclosing drive. This is the
      //                   gap that let a tenant point at a drive no claim
      //                   covered; refusing turns a confusing failure at upload
      //                   time into an actionable one at save time.
      //   shared-drive  — claimable, so fall through to the availability check.
      //
      // Probed with THIS district's own key as soon as one is STORED — not
      // only once verified. This is the step verification itself depends on
      // (a key can't be verified until a root folder is set), so gating it on
      // verified deadlocks any district set up on its own account from day
      // one: the probe runs as the platform account, which was never added to
      // that district's drive, and the failure then names the district's own
      // account, which is already a member. See setupCredentialForTenant.
      const cred = await setupCredentialForTenant(tenantId);
      const shareEmail = await driveShareEmailFor(tenantId);

      let location: DriveLocation;
      try {
        location = await describeDriveLocation(cred, rootFolderId);
      } catch (e) {
        console.error("[/api/settings] shared drive resolution failed:", e);
        // "Try again" is the wrong advice when there is no service account to
        // try with — that state needs an admin to go add a key, and it never
        // clears on its own.
        if (e instanceof DriveNotConfiguredError) {
          return NextResponse.json(
            {
              error:
                "Google Drive isn't connected yet, so the folder can't be checked. Add the service account key in Settings → Google Integration first.",
              code: "drive-not-configured" satisfies DriveErrorCode,
            },
            { status: 400 }
          );
        }
        return NextResponse.json(
          {
            error:
              "Could not check that folder with Google Drive just now. Nothing was saved — please try again.",
            code: "transient" satisfies DriveErrorCode,
          },
          { status: 502 }
        );
      }
      if (location.state === "not-visible") {
        return NextResponse.json(
          {
            error:
              `We can't open that folder yet. Add ${shareEmail} to the Shared Drive as a Content Manager (or higher), then choose the folder again.`,
            code: "needs-share" satisfies DriveErrorCode,
            shareEmail,
          },
          { status: 400 }
        );
      }
      if (location.state === "my-drive") {
        return NextResponse.json(
          {
            error:
              "That folder is not inside a Shared Drive. Uploads would fail, because the service account has no My Drive storage of its own. Move the folder into a Shared Drive and try again.",
            code: "my-drive" satisfies DriveErrorCode,
          },
          { status: 400 }
        );
      }
      const sharedDriveId = location.sharedDriveId;

      // Unconditional — runs the same way regardless of which credential
      // resolved `location` above. This is NOT redundant once a district has
      // its own key: it protects against an admin's own Google session (which
      // picks folders independently of any service account) pointing at a
      // Shared Drive another tenant already claimed, and isDriveFileInTenantScope
      // (src/lib/google/drive-scope.ts) depends on every configured drive
      // having a claim row to know which district's files it may delete.
      // Skipping this for tenant-credential districts is real Phase 4 work —
      // see docs/drive-tenant-oauth-plan.md §8 — not a small edit to make here.
      const availability = await checkDriveAvailability(sharedDriveId, tenantId);
      if (!availability.available) {
        return NextResponse.json(
          {
            error: availability.claimedBy
              ? `That folder is inside a Shared Drive configured by ${availability.claimedBy}. Use a Shared Drive belonging to this district.`
              : "That folder is inside a Shared Drive configured by another district. Use a Shared Drive belonging to this district.",
            code: "claimed" satisfies DriveErrorCode,
          },
          { status: 409 }
        );
      }
      claimTarget = { sharedDriveId, folderId: rootFolderId, tenantId };
      writesToAfterSave = { tenantId, value: "drive" };
    }
  }

  // Claim BEFORE writing, and fail the request if the claim doesn't stick.
  //
  // The old order wrote the settings first and logged a claim failure as
  // non-fatal, which left the tenant pointed at a Shared Drive it held no
  // claim on — precisely the state claims exist to prevent, arrived at
  // through the code path meant to enforce them. claimDrive()'s conditional
  // upsert also declines to hand the drive over when another tenant won a
  // concurrent race, so a failure here carries real meaning.
  if (claimTarget) {
    try {
      await claimDrive(claimTarget.sharedDriveId, claimTarget.tenantId, claimTarget.folderId);
    } catch (e) {
      console.error("[/api/settings] drive claim failed:", e);
      return NextResponse.json(
        {
          error:
            "Could not record this district's claim on that Shared Drive. Nothing was saved — please try again.",
        },
        { status: 500 }
      );
    }
  }

  const now = new Date();

  // One statement for the whole batch: `key` is unique, so each row is
  // inserted or overwritten in place. It used to be a read and a write per key
  // in sequence (33 round trips for the AI Tools panel), and a failure partway
  // left the save half-applied.
  //
  // Written through writeTenantSettings so the same transaction records which
  // keys actually changed, and who changed them (settings_audit). updatedAt
  // alone cannot say: every submitted key is stamped, changed or not.
  if (writable.length > 0) {
    const actor = await resolveSettingsActor(result.user);
    await writeTenantSettings(
      db,
      writable.map(([key, value]) => [key, String(value)] as const),
      actor,
      "settings_page",
      now,
    );
  }

  // After the folder is stored, never before: a failed save must not leave a
  // district writing to a Drive folder it does not have.
  if (writesToAfterSave) {
    await setFileWritesTo(writesToAfterSave.tenantId, writesToAfterSave.value);
  }

  // Invalidate this district's cached settings so new values take effect
  // immediately. Only this district's: the save cannot change another
  // district's settings or any platform setting, and clearing everything made
  // every district on this instance re-read its settings on the next request.
  const savedTenantId = await getTenantId().catch(() => null);
  if (savedTenantId) forgetTenantSettings(savedTenantId);
  else clearSettingsCache();
  // Google auth clients are keyed on the credential itself, which no setting
  // written here holds; a Drive folder change is the one save that touches
  // Drive at all, so only that still clears them, as before.
  if (rootFolderEntry) clearAuthCache();

  // Return updated settings
  const rows = await db.select().from(settings);
  const data: Record<string, string> = {};
  for (const row of rows) {
    data[row.key] = row.value;
  }
  return NextResponse.json(skipped.length ? { data, skipped } : { data });
}
