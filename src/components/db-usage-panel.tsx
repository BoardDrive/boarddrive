"use client";

/**
 * Neon database usage and estimated cost for the current month and the one
 * before it.
 *
 * Unlike ai-usage-panel.tsx, the cost shown here is NOT the vendor's own
 * number — Neon's consumption API returns raw compute/storage/transfer
 * metrics, not a dollar figure, so the $ column is calculated from Neon's
 * published per-metric rates (src/lib/neon/usage-report.ts) and can drift if
 * Neon changes pricing. The raw usage numbers themselves are Neon's.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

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
  /** False for a Neon project with no matching row in the tenant registry. */
  isRegisteredTenant: boolean;
}

interface PeriodRow {
  month: string;
  start: string;
  end: string;
  districts: DistrictRow[];
  totalCostUsd: number;
  hasUnratedProjects: boolean;
  truncated: boolean;
}

interface UsageData {
  configured: boolean;
  error?: string;
  generatedAt?: string;
  periods: PeriodRow[];
}

function usd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function decimal(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** "2026-08" → "August 2026". Parsed as UTC-noon to dodge timezone rollback. */
function monthLabel(month: string): string {
  const date = new Date(`${month}-01T12:00:00Z`);
  return date.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}

const ALL = "__all__";

const cellStyle: React.CSSProperties = {
  padding: "0.5rem 0.75rem",
  fontSize: "0.875rem",
  color: "var(--text)",
  borderBottom: "1px solid var(--border-light)",
};

const headStyle: React.CSSProperties = {
  padding: "0.5rem 0.75rem",
  fontSize: "0.75rem",
  fontWeight: 600,
  letterSpacing: "0.05em",
  textTransform: "uppercase",
  color: "var(--text-light)",
  borderBottom: "1px solid var(--border)",
  textAlign: "left",
};

function PeriodTable({
  period,
  tenantFilter,
  showUnregistered,
}: {
  period: PeriodRow;
  tenantFilter: string;
  showUnregistered: boolean;
}) {
  const scoped =
    tenantFilter === ALL ? period.districts : period.districts.filter((d) => d.tenantId === tenantFilter);
  const districts = showUnregistered ? scoped : scoped.filter((d) => d.isRegisteredTenant);
  const hiddenUnregistered = scoped.filter((d) => !d.isRegisteredTenant);

  // Recomputed from what's actually shown, not the server's period-wide
  // totals — those include rows this view may be hiding.
  const totalCostUsd = districts.reduce((sum, d) => sum + (d.totalCostUsd ?? 0), 0);
  const hasUnratedProjects = districts.some((d) => d.totalCostUsd === null);
  const hiddenCostUsd = hiddenUnregistered.reduce((sum, d) => sum + (d.totalCostUsd ?? 0), 0);

  return (
    <div className="mb-6">
      <div className="flex items-baseline justify-between mb-2 flex-wrap gap-2">
        <h3 style={{ fontSize: "0.9375rem", fontWeight: 600, color: "var(--text)" }}>
          {monthLabel(period.month)}
          <span style={{ color: "var(--text-muted)", fontWeight: 400, marginLeft: "0.5rem" }}>
            {period.start} – {period.end}
          </span>
          {period.truncated && (
            <span style={{ color: "var(--danger)", fontWeight: 400, marginLeft: "0.5rem", fontSize: "0.8125rem" }}>
              (partial — early days fell outside Neon&apos;s 60-day usage window)
            </span>
          )}
        </h3>
        <span style={{ fontSize: "0.9375rem", fontWeight: 600, color: "var(--primary-700)" }}>
          {usd(totalCostUsd)}
          {hasUnratedProjects && (
            <span style={{ color: "var(--text-muted)", fontWeight: 400, marginLeft: "0.5rem" }}>
              (excludes unrated projects)
            </span>
          )}
        </span>
      </div>

      {!showUnregistered && hiddenUnregistered.length > 0 && (
        <p style={{ color: "var(--text-muted)", fontSize: "0.8125rem", padding: "0.25rem 0 0.5rem" }}>
          {hiddenUnregistered.length} unregistered project{hiddenUnregistered.length === 1 ? "" : "s"} hidden
          (~{usd(hiddenCostUsd)}) — projects with no matching district in the registry, likely leftover from
          deleted or test tenants.
        </p>
      )}

      {districts.length === 0 ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.875rem", padding: "0.5rem 0" }}>
          {tenantFilter === ALL
            ? "No Neon usage recorded for this month."
            : "This district recorded no Neon usage this month."}
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "38rem" }}>
            <thead>
              <tr>
                <th style={headStyle}>District</th>
                <th style={headStyle}>Neon Plan</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Compute (CU-hr)</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Storage (GB-mo)</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Transfer (GB)</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Est. Cost</th>
              </tr>
            </thead>
            <tbody>
              {districts.map((d) => (
                <tr key={d.tenantId}>
                  <td style={cellStyle}>
                    {d.name}
                    {d.slug && (
                      <span style={{ color: "var(--text-muted)", marginLeft: "0.4rem" }}>/{d.slug}</span>
                    )}
                    {!d.isRegisteredTenant && (
                      <span
                        style={{
                          color: "var(--text-muted)",
                          marginLeft: "0.4rem",
                          fontSize: "0.75rem",
                          fontStyle: "italic",
                        }}
                      >
                        (unregistered)
                      </span>
                    )}
                  </td>
                  <td style={{ ...cellStyle, color: "var(--text-muted)" }}>{d.neonPlan ?? "—"}</td>
                  <td style={{ ...cellStyle, textAlign: "right" }}>{decimal(d.computeCuHours)}</td>
                  <td style={{ ...cellStyle, textAlign: "right" }}>{decimal(d.storageGbMonths)}</td>
                  <td style={{ ...cellStyle, textAlign: "right" }}>{decimal(d.transferGb)}</td>
                  <td style={{ ...cellStyle, textAlign: "right", fontWeight: 600 }}>
                    {d.totalCostUsd === null ? (
                      <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>unrated plan</span>
                    ) : (
                      usd(d.totalCostUsd)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function DbUsagePanel() {
  const [data, setData] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tenantFilter, setTenantFilter] = useState<string>(ALL);
  // Off by default: an "Unknown project" row is almost always leftover from a
  // deleted or test tenant, not something a platform admin wants front and
  // center in the district-by-district cost table.
  const [showUnregistered, setShowUnregistered] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    if (refresh) setRefreshing(true);
    try {
      const res = await fetch(`/api/platform/db-usage${refresh ? "?refresh=1" : ""}`);
      const json = await res.json();
      setData(json?.data ?? { configured: true, error: "Could not load usage.", periods: [] });
    } catch {
      setData({ configured: true, error: "Could not load usage.", periods: [] });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  return (
    <div
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5 flex-wrap gap-2">
        <h2
          className="font-semibold tracking-widest uppercase"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Database Usage &amp; Spend
        </h2>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading || refreshing}
          className="px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200 disabled:opacity-50"
          style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-light)" }}
        >
          {refreshing && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {loading ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>Loading usage…</p>
      ) : !data?.configured ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          NEON_API_KEY / NEON_ORG_ID are not configured, so there is no fleet-wide Neon project to
          report on.
        </p>
      ) : data.error ? (
        <p style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>{data.error}</p>
      ) : (
        <>
          {(() => {
            // Only registered tenants are worth picking by name in the
            // dropdown — "unregistered" rows are a bucket you toggle on, not
            // something you'd look up individually.
            const districts = new Map<string, string>();
            for (const p of data.periods) {
              for (const d of p.districts) if (d.isRegisteredTenant) districts.set(d.tenantId, d.name);
            }
            return (
              <div className="mb-4 flex items-center gap-4 flex-wrap">
                {districts.size >= 2 && (
                  <div className="flex items-center gap-2">
                    <label htmlFor="db-usage-district" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                      District
                    </label>
                    <select
                      id="db-usage-district"
                      value={tenantFilter}
                      onChange={(e) => setTenantFilter(e.target.value)}
                      className="px-2 py-1.5 rounded-lg"
                      style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
                    >
                      <option value={ALL}>All districts</option>
                      {[...districts.entries()]
                        .sort((a, b) => a[1].localeCompare(b[1]))
                        .map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
                <label className="flex items-center gap-1.5" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                  <input
                    type="checkbox"
                    checked={showUnregistered}
                    onChange={(e) => setShowUnregistered(e.target.checked)}
                  />
                  Show unregistered projects
                </label>
              </div>
            );
          })()}
          {data.periods.map((p) => (
            <PeriodTable key={p.month} period={p} tenantFilter={tenantFilter} showUnregistered={showUnregistered} />
          ))}
          <p
            style={{
              color: "var(--text-muted)",
              fontSize: "0.8125rem",
              lineHeight: 1.6,
              borderTop: "1px solid var(--border-light)",
              paddingTop: "0.75rem",
            }}
          >
            Raw usage comes from Neon&apos;s consumption API, one project per district (the control
            database is separate and not shown). Neon does not return a dollar figure, so the Est.
            Cost column is calculated from Neon&apos;s published per-metric rates and can drift from
            your actual invoice if Neon changes pricing — treat it as an estimate, not a bill. A
            district on a local/self-hosted database (no Neon project) never appears here. An
            &quot;unregistered&quot; project has no matching row in the tenant registry — usually a
            project from a deleted or test tenant whose registry row lived elsewhere (local dev, a
            preview deployment) and was never re-pointed here; hidden by default, since it costs
            real money but isn&apos;t a district. Cached for an hour; new usage takes up to ~15
            minutes to appear in Neon&apos;s own reporting.
            {data.generatedAt && <> Last read {new Date(data.generatedAt).toLocaleString()}.</>}
          </p>
        </>
      )}
    </div>
  );
}
