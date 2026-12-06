import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { clearTenantCache } from "@/lib/tenant";
import { getTenantSettings } from "@/lib/settings";
import { AI_ENABLED_KEY } from "@/lib/ai-settings";
import {
  BETA_FEATURE_NAMES,
  betaGranted,
  getFeatureSpec,
  isBetaFeatureName,
  planClears,
} from "@/lib/features";

/**
 * Which beta capabilities a district has been granted.
 *
 * The grant is the platform's half of a beta (see `FeatureSpec.beta`): without
 * it the beta is off for the district whatever its own settings say. With it,
 * the district's own switch still decides, so GET reports both halves — and
 * the effective answer — so a platform admin can tell "granted but the
 * district has not switched it on" from "on".
 */

interface BetaFeatureRow {
  key: string;
  label: string;
  granted: boolean;
  /** The district's own toggle, or null when its database could not be read. */
  districtOn: boolean | null;
  /** The plan clears the capability's floor. */
  planAllows: boolean;
  /** Granted, switched on, plan allows, master AI switch on (where required). Null when unknown. */
  enabled: boolean | null;
}

async function describeGrants(tenantId: string): Promise<BetaFeatureRow[] | null> {
  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
    columns: { id: true, plan: true, betaFeatures: true },
  });
  if (!tenant) return null;

  // The district's own switches live in its own database, which can be
  // unreachable (suspended, mid-migration). The grant is still readable and
  // writable then, so a failed read reports "unknown" rather than failing.
  const raw = await getTenantSettings([...BETA_FEATURE_NAMES, AI_ENABLED_KEY], tenantId).catch(
    (err) => {
      console.error("[/api/admin/tenants/beta-features] district settings read failed:", err);
      return null;
    }
  );
  const aiOn = raw ? raw[AI_ENABLED_KEY] !== "false" : null;

  return BETA_FEATURE_NAMES.map((key) => {
    const spec = getFeatureSpec(key);
    const granted = betaGranted(key, tenant.betaFeatures);
    const planAllows = planClears(tenant.plan, spec.minPlan);
    const stored = raw?.[key];
    const districtOn = raw ? (stored === "true" ? true : stored === "false" ? false : spec.default) : null;
    const aiOk = spec.requiresAi ? aiOn : true;
    const enabled =
      !granted || !planAllows || districtOn === false || aiOk === false
        ? false
        : districtOn === null || aiOk === null
          ? null
          : true;
    return { key, label: spec.label, granted, districtOn, planAllows, enabled };
  });
}

// GET /api/admin/tenants/[tenantId]/beta-features - grants and effective state
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const features = await describeGrants(tenantId);
  if (!features) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  return NextResponse.json({ features });
}

// PUT /api/admin/tenants/[tenantId]/beta-features - { feature, granted }
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const body = await request.json().catch(() => null);
  const feature = body?.feature;
  const granted = body?.granted;
  if (typeof feature !== "string" || !isBetaFeatureName(feature)) {
    return NextResponse.json({ error: "Unknown beta feature." }, { status: 400 });
  }
  if (typeof granted !== "boolean") {
    return NextResponse.json({ error: "granted must be true or false." }, { status: 400 });
  }

  // One key at a time, applied in SQL rather than as a read-modify-write of
  // the whole list, so two admins toggling different betas cannot undo each
  // other.
  const next = granted
    ? sql`CASE WHEN ${tenants.betaFeatures} ? ${feature}::text THEN ${tenants.betaFeatures} ELSE ${tenants.betaFeatures} || jsonb_build_array(${feature}::text) END`
    : sql`${tenants.betaFeatures} - ${feature}::text`;

  const [updated] = await getControlDb()
    .update(tenants)
    .set({ betaFeatures: next, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId))
    .returning({ id: tenants.id });
  if (!updated) return NextResponse.json({ error: "Tenant not found." }, { status: 404 });

  // This instance at once; others within the 60s tenant-cache window.
  clearTenantCache();
  return NextResponse.json({ features: await describeGrants(tenantId) });
}
