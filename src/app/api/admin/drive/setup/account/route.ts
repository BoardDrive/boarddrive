import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { driveShareEmailFor } from "@/lib/google/drive-credential";
import { ensureTenantServiceAccount } from "@/lib/google/tenant-service-account-provisioning";
import { getTenantId, getTenantPlan, getTenantSlug } from "@/lib/tenant";
import { driveConnectDenial } from "@/lib/plan-limits";

// Minting on POST costs an IAM create, a key mint and a bounded wait for that
// key to propagate. Paid once per district, and deliberately paid while the
// admin is still in Google Drive rather than at the end of the flow.
export const maxDuration = 60;

// GET /api/admin/drive/setup/account
// Returns the email customers must add as a Drive member — this district's
// own service account once it has one, DRIVE_SHARE_EMAIL otherwise. Used by
// DriveFolderSetupModal's "needs-share" fallback and by the File Storage setup
// steps on Settings → Meeting, which both have to name the SAME address the
// auto-share step (POST /api/drive/share-folder) actually tried — a hardcoded
// address in either place sends half the districts to the wrong account.
//
// Read-only: it reports whatever is on record and never mints. The connect
// flow's POST below is the one that does.
export async function GET() {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const tenantId = await getTenantId().catch(() => null);
  const email = await driveShareEmailFor(tenantId);
  return NextResponse.json({ email });
}

// POST /api/admin/drive/setup/account
//
// Same answer as GET, but mints this district's own service account first if
// it hasn't got one. Called when the Connect Google Drive modal OPENS, so the
// account exists — and its brand-new key has propagated — during the minutes
// the admin spends in Google Drive making a Shared Drive and a folder, instead
// of at the end of the flow where the wait is time they watch a spinner for.
//
// It is also what puts the district's OWN address in front of them at step one.
// The address is the thing they may have to paste into Drive's share dialog by
// hand, and until an account exists every surface has to name the shared
// platform account instead — the account per-district accounts exist to retire.
//
// The plan gate matters as much here as on the share route: minting is what
// spends the 100-service-accounts-per-project quota, so a district that cannot
// connect a Drive must not be able to spend one by opening a modal.
//
// Provisioning failure is not an error response. The flow continues on the
// platform account exactly as it did before per-district accounts existed, and
// a district superuser can do nothing about a missing IAM grant anyway — so
// this reports the address it actually has and lets the connect flow proceed.
export async function POST() {
  const auth = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const planDenial = await driveConnectDenial(await getTenantPlan());
  if (planDenial) return planDenial;

  const tenantId = await getTenantId().catch(() => null);
  const tenantSlug = await getTenantSlug().catch(() => null);

  let status: "existing" | "created" | "unavailable" | "no-tenant" = "no-tenant";
  if (tenantId && tenantSlug) {
    status = (await ensureTenantServiceAccount(tenantId, tenantSlug)).status;
  }

  const email = await driveShareEmailFor(tenantId);
  // `dedicated` is what the UI needs to know and `status` is not it: an
  // "existing" account and a district that has always run on the platform
  // account both come back without having minted anything.
  return NextResponse.json({ email, status, dedicated: status === "existing" || status === "created" });
}
