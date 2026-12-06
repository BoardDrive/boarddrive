import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { clearTenantCache } from "@/lib/tenant";
import {
  rotateControlSecrets,
  type RotationMode,
} from "@/lib/db/rotate-secret-box";

/**
 * POST /api/admin/secret-box/rotate[?dryRun=1|?verify=1]
 *
 * Re-encrypt the control DB's tenant secrets from TENANT_DB_CRED_KEY_OLD to
 * TENANT_DB_CRED_KEY.
 *
 * Exists so a rotation never requires pulling the keys — or the control-DB
 * connection string — onto someone's laptop. Both keys are already in the
 * hosting environment; this runs the rotation there and reports back counts
 * only. The response deliberately carries no key material, ciphertext, or
 * decrypted plaintext, since echoing any of it would defeat the reason for
 * running server-side at all.
 *
 * The equivalent CLI (scripts/rotate-secret-box-key.ts) stays as the
 * break-glass path for when the app will not boot.
 *
 * Modes mirror the CLI: default applies, `?dryRun=1` reports without writing,
 * `?verify=1` answers "is it safe to remove TENANT_DB_CRED_KEY_OLD yet".
 *
 * PLATFORM_ADMIN only, like every other write to the tenant registry. The
 * endpoint cannot leak secrets and cannot destroy them: re-encrypting to the
 * key already in the environment is idempotent, so the worst a misfire does is
 * rewrite rows to the value they already hold.
 */

// Pure CPU plus one UPDATE per tenant, no external calls — but the default 10s
// budget is thin if the fleet grows, and a rotation killed midway is far more
// awkward to reason about than one that simply took a while.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const params = req.nextUrl.searchParams;
  const mode: RotationMode = params.get("verify")
    ? "verify"
    : params.get("dryRun")
      ? "dry-run"
      : "apply";
  const tenantSlug = params.get("tenant") ?? undefined;

  let report;
  try {
    report = await rotateControlSecrets({ mode, tenantSlug });
  } catch (err) {
    // Misconfigured keys are the expected failure here — a missing
    // TENANT_DB_CRED_KEY_OLD, a wrong length, or both vars set to the same
    // key. Those messages name env vars, never their values, so they are safe
    // to return and are the whole diagnosis.
    const message = err instanceof Error ? err.message : "Rotation failed.";
    console.error("[/api/admin/secret-box/rotate] failed:", message);
    return NextResponse.json({ error: message }, { status: 400 });
  }

  // Cached tenant rows still hold the pre-rotation ciphertext. Reads accept
  // either key while both are set, so this is not a correctness bug — but the
  // cache would otherwise keep serving old-key values for up to its TTL,
  // which is exactly the window a --verify run is trying to measure.
  if (mode === "apply") clearTenantCache();

  return NextResponse.json({
    status: "success",
    mode: report.mode,
    totals: report.totals,
    tenants: report.tenants,
    orphanedTenants: report.orphanedTenants,
    safeToRetireOldKey: report.safeToRetireOldKey,
    ...(report.totals.orphaned > 0 && {
      warning:
        `${report.totals.orphaned} secret(s) could not be read with either key. ` +
        "Do NOT remove TENANT_DB_CRED_KEY_OLD — these were encrypted under a third key.",
    }),
  });
}
