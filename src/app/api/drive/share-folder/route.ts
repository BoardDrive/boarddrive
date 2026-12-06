import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { refuseDriveGrantWhileImpersonating } from "@/lib/google/impersonation-guard";
import { getValidAccessToken } from "@/lib/google/token";
import { shareFolderAsUser, isPopulatedFolderError } from "@/lib/google/drive";
import { driveShareGranteeFor } from "@/lib/google/drive-credential";
import {
  ensureTenantServiceAccount,
  ensureTenantShareGroup,
} from "@/lib/google/tenant-service-account-provisioning";
import { getTenantId, getTenantPlan, getTenantSlug } from "@/lib/tenant";
import { driveConnectDenial } from "@/lib/plan-limits";

// Provisioning a service account on this path costs an IAM create, a key mint
// and a bounded wait for that key to propagate — tens of seconds in the worst
// case, on the one request per district that ever pays it.
export const maxDuration = 60;

// POST /api/drive/share-folder — body: { folderId }
//
// Shares a Drive folder the caller has already opened (via the Picker, so
// `drive.file` scope covers it) with the service account, using the caller's
// own OAuth token — one click in place of the manual "add this email to your
// Shared Drive" step every setup path otherwise requires.
//
// The account it shares with is district-specific once one exists
// (driveShareGranteeFor) — sharing with the generic address too would keep
// growing that account's reach for districts that have already moved off it.
//
// And if the district has none yet, this is where it gets one. Connecting a
// folder is the first moment a district actually needs its own account and the
// only one where we can grant it access in the same flow, so provisioning is
// pulled forward to here rather than left to tenant creation — which skips it
// for self-serve signups (FREE can't connect a Drive) and never revisits that
// call when the district upgrades. Without this, a district that pays and then
// connects a Drive is told to share with the shared platform address, putting
// the very account per-district accounts exist to retire into a brand-new
// district's Shared Drive.
//
// Best-effort by design, with ONE exception: a populated folder answers 400
// with code "not-empty", which the caller does stop on (the folder itself is
// the problem, and no later step recovers from it). Every other failure here
// is non-fatal — the caller proceeds straight to the save step, which repeats
// its own "can the service account see this folder" check and — if sharing
// really was the problem — reports it the same way it always has. So this
// route can fail on a missing/expired Google token, a Workspace policy that
// blocks external sharing, or a folder the admin's own role can't grant
// permissions on, and none of that needs to be diagnosed here; it just needs
// to fail cleanly.
export async function POST(req: NextRequest) {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  // Shares with the caller's OWN Google token; while impersonating, the user
  // here is the target, whose Drive this would act on.
  const refused = await refuseDriveGrantWhileImpersonating();
  if (refused) return refused;

  // FREE cannot connect a Drive, and the refusal has to land HERE and not only
  // on the settings write. This route grants the service account real access to
  // a real folder in the district's Drive, so without this check a FREE district
  // gets that grant and then a 403 on the very next step — leaving a permission
  // behind in their Drive for a connection that will never exist, which nothing
  // afterwards cleans up.
  const planDenial = await driveConnectDenial(await getTenantPlan());
  if (planDenial) return planDenial;

  const { folderId } = (await req.json().catch(() => ({}))) as { folderId?: string };
  if (typeof folderId !== "string" || !folderId.trim()) {
    return NextResponse.json({ error: "Missing folderId" }, { status: 400 });
  }

  const tenantId = await getTenantId().catch(() => null);
  const tenantSlug = await getTenantSlug().catch(() => null);

  // Before the token check on purpose. An admin who signed in by magic link has
  // no Google token, so the share below can't run at all — but the district
  // still gets its own account, and the manual "add this address to your Shared
  // Drive" instruction every downstream step falls back to (driveShareGranteeFor,
  // via GET /api/admin/drive/setup/account) then names that account instead of
  // the shared platform one. Non-fatal by contract: `unavailable` just means
  // this district stays on the platform account, as it did before.
  if (tenantId && tenantSlug) {
    await ensureTenantServiceAccount(tenantId, tenantSlug);

    // And confirm the share group on record still EXISTS, because the address
    // below is about to be handed to Google as a real identity. A record whose
    // group is gone fails here as a Drive 400 naming the district's Workspace,
    // and every fallback the flow has — the manual "add this address" step
    // included — repeats the same dead address. Non-fatal like everything else
    // on this path: a district that cannot get a group keeps whatever address
    // it has and the flow proceeds exactly as before.
    try {
      await ensureTenantShareGroup(tenantId, tenantSlug);
    } catch (e) {
      console.error("[/api/drive/share-folder] share group check failed (non-fatal):", e);
    }
  }

  let accessToken: string;
  try {
    accessToken = await getValidAccessToken(auth.user.id);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "No Google account linked" },
      { status: 400 }
    );
  }

  // Both halves matter: the address, and what kind of identity it is. A
  // district on a Workspace share group is granted a GROUP permission, and
  // Drive refuses the same address declared as a user.
  const { email: shareEmail, type: shareType } = await driveShareGranteeFor(tenantId);

  try {
    await shareFolderAsUser(accessToken, folderId.trim(), shareEmail, shareType);
  } catch (e) {
    console.error("[/api/drive/share-folder] share failed:", e);

    // The one failure the caller must NOT treat as best-effort. A folder with
    // files already in it can't be granted through `drive.file`, and no later
    // step recovers from that — the fix is a different folder, so say so here
    // instead of letting the flow continue and fail with share-the-drive
    // advice that would not help.
    if (isPopulatedFolderError(e)) {
      return NextResponse.json(
        {
          error:
            "That folder already has files in it, so access can't be set up automatically. " +
            "Please create a new, empty folder inside your Shared Drive.",
          code: "not-empty",
        },
        { status: 400 }
      );
    }

    const status =
      (e as { code?: number })?.code ?? (e as { response?: { status?: number } })?.response?.status;
    return NextResponse.json(
      {
        error:
          status === 403
            ? "Your Google account can't grant access to that folder — you may need to be its owner or a Manager on the Shared Drive."
            : e instanceof Error
            ? e.message
            : "Could not share the folder",
      },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true, sharedWith: shareEmail });
}
