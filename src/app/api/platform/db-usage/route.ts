/**
 * GET /api/platform/db-usage — Neon compute/storage/transfer usage and
 * estimated cost, per district.
 *
 * Platform-admin only, mirroring /api/platform/ai-usage. The one difference
 * that matters: Neon's consumption API returns raw metrics, not a dollar
 * figure, so `totalCostUsd` here is calculated from Neon's published rates
 * (src/lib/neon/usage-report.ts) rather than read straight off an invoice —
 * it can drift if Neon changes pricing, unlike the AI Gateway numbers.
 *
 * District names are joined in from the control DB by `neonProjectId`, since
 * the consumption API only knows Neon project ids.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { neonConsumptionConfigured } from "@/lib/neon/api";
import {
  fetchNeonUsageReport,
  NeonUsageError,
  type NeonUsageReport,
} from "@/lib/neon/usage-report";


/** Months shown: this one and the one before. */
const MONTHS = 2;

/** Same rationale as /api/platform/ai-usage: derived data, a vendor call behind it. */
const CACHE_TTL_MS = 60 * 60 * 1000;

let cache: { report: NeonUsageReport; expiresAt: number } | null = null;

interface DistrictRow {
  tenantId: string;
  name: string;
  slug: string | null;
  plan: string | null;
  neonPlan: string | null;
  computeCuHours: number;
  storageGbMonths: number;
  transferGb: number;
  totalCostUsd: number | null;
  /**
   * False when the Neon project has no matching row in the tenant registry —
   * almost always a project left behind by a deleted or test tenant that was
   * never removed from Neon itself, still accumulating real cost.
   */
  isRegisteredTenant: boolean;
}

export async function GET(request: NextRequest) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  if (!neonConsumptionConfigured()) {
    return NextResponse.json(
      { data: { configured: false, periods: [] } },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  const now = new Date();

  let report: NeonUsageReport;
  if (!refresh && cache && cache.expiresAt > Date.now()) {
    report = cache.report;
  } else {
    try {
      report = await fetchNeonUsageReport(now, MONTHS);
      cache = { report, expiresAt: Date.now() + CACHE_TTL_MS };
    } catch (err) {
      console.error("[/api/platform/db-usage] report failed:", err);
      const message = err instanceof NeonUsageError ? err.message : "Could not load Neon usage.";
      // 200 with an error field, not a 5xx — this is one card on a settings
      // page that has to keep rendering its other sections.
      return NextResponse.json(
        { data: { configured: true, error: message, periods: [] } },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  const registry = await getControlDb()
    .select({
      id: tenants.id,
      name: tenants.name,
      slug: tenants.slug,
      plan: tenants.plan,
      neonProjectId: tenants.neonProjectId,
    })
    .from(tenants);
  const byProjectId = new Map(
    registry.filter((t) => t.neonProjectId).map((t) => [t.neonProjectId as string, t])
  );

  const periods = report.periods.map((p) => {
    const districts: DistrictRow[] = p.projects.map((row) => {
      const tenant = byProjectId.get(row.neonProjectId);
      return {
        tenantId: tenant?.id ?? row.neonProjectId,
        name: tenant?.name ?? `Unknown project (${row.neonProjectId})`,
        slug: tenant?.slug ?? null,
        plan: tenant?.plan ?? null,
        neonPlan: row.plan,
        computeCuHours: row.computeCuHours,
        storageGbMonths: row.storageGbMonths,
        transferGb: row.transferGb,
        totalCostUsd: row.totalCostUsd,
        isRegisteredTenant: !!tenant,
      };
    });
    districts.sort((a, b) => (b.totalCostUsd ?? 0) - (a.totalCostUsd ?? 0));

    return {
      month: p.period.month,
      start: p.period.start,
      end: p.period.end,
      districts,
      totalCostUsd: districts.reduce((sum, d) => sum + (d.totalCostUsd ?? 0), 0),
      // A period where every row has an unrated plan (e.g. all Enterprise) has
      // no meaningful total — say so instead of showing a confident $0.
      hasUnratedProjects: districts.some((d) => d.totalCostUsd === null),
      // Cut short by Neon's 60-day daily-granularity lookback limit — see
      // src/lib/neon/usage-report.ts. Happens only for the older of the two
      // months, and only near month boundaries.
      truncated: p.truncated,
    };
  });

  return NextResponse.json(
    { data: { configured: true, generatedAt: report.generatedAt, periods } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
