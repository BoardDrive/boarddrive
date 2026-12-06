import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { getTenantSetting, clearSettingsCache } from "@/lib/settings";
import { clearAuthCache } from "@/lib/google/credentials";
import { proveTenantDriveAccess } from "@/lib/google/tenant-drive-probe";
import {
  getServiceAccountInfo,
  setServiceAccount,
  setShareGroupMetadata,
  markVerified,
  clearServiceAccount,
} from "@/lib/google/tenant-service-account";
import { deleteTenantServiceAccount } from "@/lib/google/tenant-service-account-provisioning";
import { driveShareEmailFor, platformDriveConfigured } from "@/lib/google/drive-credential";
import {
  ensureShareGroupMember,
  provisionTenantShareGroup,
  removeShareGroupMember,
  workspaceGroupsConfigured,
  shareGroupExists,
} from "@/lib/google/workspace-groups";

/**
 * A district's own Drive service account, managed from the platform side.
 *
 * The platform account is a member of every district's Shared Drive at once, so
 * separation today rests on remembering a guard — `driveClaims` for
 * configuration paths, `getFileParents` for client-supplied file ids — with
 * nothing behind it, because the credential itself permits everything. A
 * per-district account replaces that with a boundary Google enforces.
 *
 * **PLATFORM_ADMIN only, and deliberately the only write path to
 * `tenants.drive_service_account`.** Installing one of these means minting a key
 * in the Google Cloud console, which is platform work — a district SUPERUSER has
 * no GCP access and nothing to paste. Keeping it to one route also keeps this
 * column from repeating the `driveClaims` problem, where a third write path
 * added without the guard reopens the hole.
 *
 * The tenant comes from the path rather than `getTenantId()`, so this works from
 * `/platform/tenants` — which sits outside the `/{slug}` tree and therefore has
 * no `x-tenant-*` headers to read.
 *
 * The key never leaves the server: GET returns the account's address and whether
 * it has been proven, never the key itself.
 */

// tenants.id is a Postgres uuid column. Handing an unparsable string straight
// to eq(tenants.id, tenantId) makes Postgres itself throw
// "invalid input syntax for type uuid", uncaught — a 500 for what is really a
// 400. Every route in this file (and .../federate) reaches the DB through
// this one check, so filtering the shape out here is enough for all of them.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function requirePlatformAdmin(tenantId: string) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return { response: result.response };
  if (!UUID_RE.test(tenantId)) {
    // Most common cause: a slug was passed here instead of the tenant's id —
    // this route is keyed on id, not slug.
    return { response: NextResponse.json({ error: "Tenant not found." }, { status: 404 }) };
  }
  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true, slug: true },
  });
  if (!tenant) {
    return { response: NextResponse.json({ error: "Tenant not found." }, { status: 404 }) };
  }
  return { tenant };
}

// GET /api/admin/tenants/[tenantId]/drive-service-account
//
// The share-group check (shareGroupExists) is a live Workspace Admin SDK call,
// about five Google round trips under federation, and it used to hold up the
// whole panel on every expand. It now answers a second request,
// `?check=shareGroup`, which the panel makes after it has rendered; the first
// response says whether that check applies (`shareGroupCheckPending`).
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;
  const ctx = await requirePlatformAdmin(tenantId);
  if ("response" in ctx) return ctx.response;

  if (req.nextUrl.searchParams.get("check") === "shareGroup") {
    const [info, workspaceConfigured] = await Promise.all([
      getServiceAccountInfo(tenantId),
      workspaceGroupsConfigured(),
    ]);
    return NextResponse.json({
      shareGroupMissing: await shareGroupMissingFor(info, workspaceConfigured),
    });
  }

  const [info, platformKey, rootFolderId, workspaceConfigured] = await Promise.all([
    getServiceAccountInfo(tenantId),
    platformDriveConfigured(),
    getTenantSetting("driveRootFolderId", tenantId),
    workspaceGroupsConfigured(),
  ]);

  return NextResponse.json({
    serviceAccount: info,
    // What this district falls back to while it has no verified account of its
    // own. Shown so "not configured" reads differently from "still shared".
    platformFallbackAvailable: platformKey,
    // PUT refuses without this — there would be nowhere to run the probe.
    driveRootConfigured: !!rootFolderId,
    workspaceGroupsConfigured: workspaceConfigured,
    shareGroupCheckPending: workspaceConfigured && !!info?.shareGroupEmail,
  });
}

// A recorded share group is not a group that exists. One district's did not,
// and nothing in the product said so — the panel showed a share address, the
// "Create share group" button was hidden because a group was on record, and
// the gap only surfaced as a Drive 400 during that district's Drive setup.
// `null` (could not tell) is reported as "not missing": this is a hint for
// the operator, and a repair button that appears on a transient Admin SDK
// failure would be worse than one that occasionally does not.
async function shareGroupMissingFor(
  info: Awaited<ReturnType<typeof getServiceAccountInfo>>,
  workspaceConfigured: boolean
): Promise<boolean> {
  if (!workspaceConfigured || !info?.shareGroupEmail) return false;
  return (await shareGroupExists(info.shareGroupEmail).catch(() => null)) === false;
}

// PUT /api/admin/tenants/[tenantId]/drive-service-account — body: { keyJson }
//
// Stores the key, then proves it by writing to the district's Drive root and
// deleting the probe. Verification is not optional: the district still has to
// add this account to their Shared Drive by hand, and an unproven key would
// route every Drive call in the district to a credential that 404s.
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;
  const ctx = await requirePlatformAdmin(tenantId);
  if ("response" in ctx) return ctx.response;

  const { keyJson } = (await req.json().catch(() => ({}))) as { keyJson?: string };
  if (typeof keyJson !== "string" || !keyJson.trim()) {
    return NextResponse.json({ error: "Missing keyJson" }, { status: 400 });
  }

  const rootFolderId = await getTenantSetting("driveRootFolderId", tenantId);
  if (!rootFolderId) {
    return NextResponse.json(
      { error: "Set this district's Drive root folder before adding a service account." },
      { status: 400 }
    );
  }

  const previous = await getServiceAccountInfo(tenantId);

  let info, installId;
  try {
    ({ info, installId } = await setServiceAccount(tenantId, keyJson.trim()));
  } catch (e) {
    // clientEmailOf's messages are written for whoever is holding the paste box.
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Invalid service account key" },
      { status: 400 }
    );
  }
  clearAuthCache();

  if (await workspaceGroupsConfigured()) {
    try {
      if (info.shareGroupEmail) {
        await ensureShareGroupMember(info.shareGroupEmail, info.clientEmail);
      } else {
        const group = await provisionTenantShareGroup(ctx.tenant.slug, info.clientEmail);
        await setShareGroupMetadata(
          tenantId,
          group.shareGroupEmail,
          group.shareGroupId,
          installId
        );
      }
      const previousEmail = previous?.clientEmail;
      const previousGroup = previous?.shareGroupEmail;
      if (
        previousEmail &&
        previousGroup &&
        previousEmail !== info.clientEmail
      ) {
        await removeShareGroupMember(previousGroup, previousEmail).catch((err) => {
          console.error(
            "[/api/admin/tenants/drive-service-account] could not remove previous SA from share group (non-fatal):",
            err
          );
        });
      }
    } catch (err) {
      console.error(
        "[/api/admin/tenants/drive-service-account] share group member attach failed (non-fatal):",
        err
      );
    }
  }

  const shareEmail = await driveShareEmailFor(tenantId);
  const currentInfo = await getServiceAccountInfo(tenantId);

  // Prove it against the district's own Drive. Shared with rotation so both
  // paths attest the same thing the same way — see tenant-drive-probe. No
  // propagation retry: a pasted key is not newly minted, so a refusal here is
  // a real answer rather than something that clears in a second.
  try {
    await proveTenantDriveAccess(tenantId, rootFolderId);
  } catch (e) {
    const status =
      (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status;
    // The key stays stored but unverified, so traffic keeps using the platform
    // account. Share the drive and save again — no need to re-paste.
    const detail =
      status === 404 || status === 403
        ? `Drive denied access. Add ${shareEmail} to this district's Shared Drive as a Content Manager, then save again.`
        : e instanceof Error
          ? e.message
          : "Unknown error";
    return NextResponse.json(
      { error: `Key stored but not yet usable: ${detail}`, serviceAccount: currentInfo },
      { status: 400 }
    );
  }

  // Only verifies the key this request probed. A concurrent save that landed
  // in between owns the column now, and stamping it would mark a credential
  // verified that nothing tested.
  if (!(await markVerified(tenantId, installId))) {
    return NextResponse.json(
      {
        error:
          "Another key was saved for this district while this one was being verified. Save again to verify the key you want.",
        serviceAccount: await getServiceAccountInfo(tenantId),
      },
      { status: 409 }
    );
  }
  clearSettingsCache();
  return NextResponse.json({ serviceAccount: await getServiceAccountInfo(tenantId) });
}

// DELETE /api/admin/tenants/[tenantId]/drive-service-account
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const { tenantId } = await params;
  const ctx = await requirePlatformAdmin(tenantId);
  if ("response" in ctx) return ctx.response;

  const platformKey = await platformDriveConfigured();
  if (!platformKey) {
    // Without a platform key there is nothing to fall back to, and removing
    // this would take the district's Drive offline entirely.
    return NextResponse.json(
      {
        error:
          "No platform service account is configured, so removing this district's account would disable Drive for it.",
      },
      { status: 409 }
    );
  }

  // Delete the GCP side FIRST, and only clear the stored reference once that
  // actually succeeds — the opposite order from tenant deletion. There the
  // registry row is being destroyed anyway, so GCP cleanup is a pure bonus
  // that must never block it; here it is the whole point of clicking
  // "Remove", and clearing the DB reference regardless of whether GCP
  // cleanup worked would recreate exactly the orphaned-credential problem
  // this exists to close, just with no trace left to find it by.
  try {
    await deleteTenantServiceAccount(tenantId);
  } catch (e) {
    console.error("[/api/admin/tenants/drive-service-account] GCP delete failed:", e);
    return NextResponse.json(
      {
        error:
          "Could not delete this account in Google Cloud, so nothing was changed here either: " +
          (e instanceof Error ? e.message : "unknown error") +
          ". Delete it by hand in GCP Console, or grant Service Account Admin and try Remove again.",
      },
      { status: 502 }
    );
  }

  await clearServiceAccount(tenantId);
  clearAuthCache();
  clearSettingsCache();
  return NextResponse.json({ serviceAccount: null });
}
