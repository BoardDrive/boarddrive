/**
 * GET /api/platform/ai-usage — AI gateway spend, by district and by feature.
 *
 * Platform-admin only. Reads from the Vercel AI Gateway's reporting endpoint
 * rather than from a table of our own: the gateway's numbers are the invoice,
 * so they cannot drift from what we are actually billed.
 *
 * District names are joined in from the control DB, because the report keys
 * districts by the tenant id we stamp as `user` on every request and a page of
 * UUIDs answers nothing.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import {
  fetchUsageReport,
  reportingConfigured,
  GatewayReportError,
  type UsageReport,
} from "@/lib/vercel/ai-gateway-report";


/** Months shown: this one and the one before. */
const MONTHS = 2;

/**
 * Cached in memory rather than in `platform_settings`.
 *
 * A report is derived data with a vendor as its source of truth, so persisting
 * it would add a settings row to keep fresh and invalidate for no benefit. Per
 * instance is good enough for a page a handful of platform admins open: the
 * worst case is a few extra reads of a vendor endpoint after a deploy.
 */
const CACHE_TTL_MS = 60 * 60 * 1000;

let cache: { report: UsageReport; expiresAt: number } | null = null;

interface DistrictRow {
  tenantId: string;
  name: string;
  slug: string | null;
  plan: string | null;
  totalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
}

export async function GET(request: NextRequest) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  if (!(await reportingConfigured())) {
    return NextResponse.json(
      { data: { configured: false, periods: [] } },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  const now = new Date();

  let report: UsageReport;
  if (!refresh && cache && cache.expiresAt > Date.now()) {
    report = cache.report;
  } else {
    try {
      report = await fetchUsageReport(now, MONTHS);
      cache = { report, expiresAt: Date.now() + CACHE_TTL_MS };
    } catch (err) {
      console.error("[/api/platform/ai-usage] report failed:", err);
      const message =
        err instanceof GatewayReportError
          ? err.message
          : "Could not load the usage report.";
      // 200 with an error field, not a 5xx: this is one card on a settings page
      // that has to keep rendering its other sections. The card shows the
      // reason instead of the table.
      return NextResponse.json(
        { data: { configured: true, error: message, periods: [] } },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  // Registry lookup, not a tenant-DB read — district names live in the control
  // DB and this route is not scoped to any one tenant.
  const registry = await getControlDb()
    .select({
      id: tenants.id,
      name: tenants.name,
      slug: tenants.slug,
      plan: tenants.plan,
    })
    .from(tenants);
  const byId = new Map(registry.map((t) => [t.id, t]));

  const periods = report.periods.map((p) => {
    const districts: DistrictRow[] = p.byTenant.map((row) => {
      const tenant = byId.get(row.key);
      return {
        tenantId: row.key,
        // A key with no registry row is either the "unattributed" sentinel or a
        // district that has since been deleted. Both are real spend, so they
        // stay in the table under a label that says which.
        name:
          tenant?.name ??
          (row.key === "unattributed" ? "Unattributed" : `Unknown (${row.key.slice(0, 8)})`),
        slug: tenant?.slug ?? null,
        plan: tenant?.plan ?? null,
        totalCostUsd: row.totalCostUsd,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        requestCount: row.requestCount,
      };
    });
    districts.sort((a, b) => b.totalCostUsd - a.totalCostUsd);

    return {
      month: p.period.month,
      start: p.period.start,
      end: p.period.end,
      districts,
      features: p.byFeature,
      totalCostUsd: districts.reduce((sum, d) => sum + d.totalCostUsd, 0),
      requestCount: districts.reduce((sum, d) => sum + d.requestCount, 0),
    };
  });

  return NextResponse.json(
    { data: { configured: true, generatedAt: report.generatedAt, periods } },
    // Spend figures for the whole fleet — never let a shared cache hold them.
    { headers: { "Cache-Control": "no-store" } }
  );
}
