"use client";

/**
 * AI spend and usage for the current month and the one before it.
 *
 * Reads the Vercel AI Gateway's own reporting rather than a table of ours, so
 * the numbers shown are the ones we are billed. That also sets the boundary
 * this component is careful to state: gateway spend only. Transcription,
 * embeddings, text-to-speech and OCR are billed by other vendors and are not
 * in these figures, which matters because a district that uploads meeting
 * audio spends real money outside the gateway.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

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

interface FeatureRow {
  key: string;
  totalCostUsd: number;
  requestCount: number;
}

interface PeriodRow {
  month: string;
  start: string;
  end: string;
  districts: DistrictRow[];
  features: FeatureRow[];
  totalCostUsd: number;
  requestCount: number;
}

interface UsageData {
  configured: boolean;
  error?: string;
  generatedAt?: string;
  periods: PeriodRow[];
}

/**
 * Four decimals, not two. A single item summary on the lite model costs a
 * fraction of a cent, and rounding it to $0.00 makes a working feature look
 * broken.
 */
function usd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function compactNumber(value: number): string {
  return value.toLocaleString();
}

/** "2026-08" → "August 2026". Parsed as UTC-noon to dodge timezone rollback. */
function monthLabel(month: string): string {
  const date = new Date(`${month}-01T12:00:00Z`);
  return date.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Turn a feature slug into something a human reads. */
function featureLabel(key: string): string {
  return key.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** Sentinel for "every district" in the filter — no tenant id can collide. */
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
}: {
  period: PeriodRow;
  tenantFilter: string;
}) {
  const [showFeatures, setShowFeatures] = useState(false);

  // Filtering happens here rather than by re-querying: every district's rows
  // are already in hand, so narrowing to one is instant and costs no vendor
  // call.
  const districts =
    tenantFilter === ALL
      ? period.districts
      : period.districts.filter((d) => d.tenantId === tenantFilter);
  const totalCostUsd =
    tenantFilter === ALL
      ? period.totalCostUsd
      : districts.reduce((sum, d) => sum + d.totalCostUsd, 0);
  const requestCount =
    tenantFilter === ALL
      ? period.requestCount
      : districts.reduce((sum, d) => sum + d.requestCount, 0);

  return (
    <div className="mb-6">
      <div className="flex items-baseline justify-between mb-2 flex-wrap gap-2">
        <h3 style={{ fontSize: "0.9375rem", fontWeight: 600, color: "var(--text)" }}>
          {monthLabel(period.month)}
          <span style={{ color: "var(--text-muted)", fontWeight: 400, marginLeft: "0.5rem" }}>
            {period.start} – {period.end}
          </span>
        </h3>
        <span style={{ fontSize: "0.9375rem", fontWeight: 600, color: "var(--primary-700)" }}>
          {usd(totalCostUsd)}
          <span style={{ color: "var(--text-muted)", fontWeight: 400, marginLeft: "0.5rem" }}>
            {compactNumber(requestCount)} requests
          </span>
        </span>
      </div>

      {districts.length === 0 ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.875rem", padding: "0.5rem 0" }}>
          {tenantFilter === ALL
            ? "No gateway usage recorded for this month."
            : "This district recorded no gateway usage this month."}
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "34rem" }}>
            <thead>
              <tr>
                <th style={headStyle}>District</th>
                <th style={headStyle}>Plan</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Requests</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Tokens (in / out)</th>
                <th style={{ ...headStyle, textAlign: "right" }}>Cost</th>
              </tr>
            </thead>
            <tbody>
              {districts.map((d) => (
                <tr key={d.tenantId}>
                  <td style={cellStyle}>
                    {d.name}
                    {d.slug && (
                      <span style={{ color: "var(--text-muted)", marginLeft: "0.4rem" }}>
                        /{d.slug}
                      </span>
                    )}
                  </td>
                  <td style={{ ...cellStyle, color: "var(--text-muted)" }}>{d.plan ?? "—"}</td>
                  <td style={{ ...cellStyle, textAlign: "right" }}>
                    {compactNumber(d.requestCount)}
                  </td>
                  <td style={{ ...cellStyle, textAlign: "right", color: "var(--text-muted)" }}>
                    {compactNumber(d.inputTokens)} / {compactNumber(d.outputTokens)}
                  </td>
                  <td style={{ ...cellStyle, textAlign: "right", fontWeight: 600 }}>
                    {usd(d.totalCostUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Hidden while one district is selected: the report groups features
          across ALL districts, so showing it here would attribute the whole
          fleet's feature mix to the one district on screen. */}
      {period.features.length > 0 && tenantFilter === ALL && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowFeatures((v) => !v)}
            style={{
              fontSize: "0.8125rem",
              color: "var(--primary-700)",
              background: "none",
              border: "none",
              padding: "0.25rem 0",
              cursor: "pointer",
            }}
          >
            {showFeatures ? "Hide" : "Show"} breakdown by feature
          </button>
          {showFeatures && (
            <div style={{ overflowX: "auto" }}>
              <table
                style={{ width: "100%", borderCollapse: "collapse", minWidth: "24rem" }}
              >
                <thead>
                  <tr>
                    <th style={headStyle}>Feature</th>
                    <th style={{ ...headStyle, textAlign: "right" }}>Requests</th>
                    <th style={{ ...headStyle, textAlign: "right" }}>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {period.features.map((f) => (
                    <tr key={f.key}>
                      <td style={cellStyle}>{featureLabel(f.key)}</td>
                      <td style={{ ...cellStyle, textAlign: "right" }}>
                        {compactNumber(f.requestCount)}
                      </td>
                      <td style={{ ...cellStyle, textAlign: "right", fontWeight: 600 }}>
                        {usd(f.totalCostUsd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AiUsagePanel() {
  const [data, setData] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tenantFilter, setTenantFilter] = useState<string>(ALL);

  const load = useCallback(async (refresh: boolean) => {
    if (refresh) setRefreshing(true);
    try {
      const res = await fetch(`/api/platform/ai-usage${refresh ? "?refresh=1" : ""}`);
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
      style={{
        background: "var(--card)",
        border: "1px solid var(--border-light)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <div className="flex items-center justify-between mb-5 flex-wrap gap-2">
        <h2
          className="font-semibold tracking-widest uppercase"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Usage &amp; Spend
        </h2>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading || refreshing}
          className="px-3 py-1.5 rounded-lg text-sm font-medium transition-all duration-200 disabled:opacity-50"
          style={{
            border: "1px solid var(--border)",
            background: "var(--surface)",
            color: "var(--text-light)",
          }}
        >
          {refreshing && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {loading ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>Loading usage…</p>
      ) : !data?.configured ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          No AI API key is configured. Add one under AI & Integrations to see usage and spend.
        </p>
      ) : data.error ? (
        <p style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>{data.error}</p>
      ) : (
        <>
          {(() => {
            // One entry per district seen in ANY period, so a district that
            // spent last month but not this one is still selectable — which is
            // exactly the month-over-month comparison this filter is for.
            const districts = new Map<string, string>();
            for (const p of data.periods) {
              for (const d of p.districts) districts.set(d.tenantId, d.name);
            }
            if (districts.size < 2) return null;
            return (
              <div className="mb-4 flex items-center gap-2 flex-wrap">
                <label
                  htmlFor="ai-usage-district"
                  style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}
                >
                  District
                </label>
                <select
                  id="ai-usage-district"
                  value={tenantFilter}
                  onChange={(e) => setTenantFilter(e.target.value)}
                  className="px-2 py-1.5 rounded-lg"
                  style={{
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontSize: "0.875rem",
                  }}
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
            );
          })()}
          {data.periods.map((p) => (
            <PeriodTable key={p.month} period={p} tenantFilter={tenantFilter} />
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
            Figures come from the Vercel AI Gateway, filtered to this app, so they match
            what BoardDrive is billed — other traffic on the same gateway is excluded.
            They cover language-model calls only — audio transcription, policy-library
            embeddings, podcast text-to-speech and OCR are billed separately and are not
            included here. Cached for an hour; new requests take a few minutes to appear.
            {data.generatedAt && (
              <> Last read {new Date(data.generatedAt).toLocaleString()}.</>
            )}
          </p>
        </>
      )}
    </div>
  );
}
