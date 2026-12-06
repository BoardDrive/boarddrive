"use client";

/**
 * Every paid vendor this deployment depends on, one row each: a live
 * connectivity/cost check where the vendor has one (Neon, the AI Gateway,
 * Resend, Deepgram, Document AI, Vercel Blob's credential presence), and a
 * "when did someone last look at this" staleness read for the two that have
 * no API at all (Vercel's own account, the coding-agent seat).
 *
 * "Mark reviewed" is offered on every row, not just the manual ones — a
 * working API key says nothing about whether the underlying subscription is
 * about to lapse, so the human check-in is a real second signal even on a
 * row this page can already ping.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

type Health = "ok" | "warning" | "error" | "unknown";

interface ServiceRow {
  id: string;
  label: string;
  description: string;
  checkKind: "live" | "configured" | "manual";
  dashboardUrl?: string;
  health: Health;
  detail: string;
  metric?: { label: string; value: string };
  lastReviewedAt?: string;
  reviewStaleDays: number | null;
  monthlyBudgetUsd?: number;
}

const HEALTH_ORDER: Record<Health, number> = { error: 0, warning: 1, unknown: 2, ok: 3 };

const HEALTH_LABEL: Record<Health, string> = {
  error: "Needs attention",
  warning: "Worth a look",
  unknown: "Not checked",
  ok: "OK",
};

const HEALTH_COLOR: Record<Health, { fg: string; bg: string }> = {
  error: { fg: "var(--danger)", bg: "var(--danger-bg)" },
  warning: { fg: "var(--warning)", bg: "var(--warning-bg)" },
  ok: { fg: "var(--success)", bg: "var(--success-bg)" },
  unknown: { fg: "var(--text-light)", bg: "var(--border-light)" },
};

const CHECK_KIND_LABEL: Record<ServiceRow["checkKind"], string> = {
  live: "Live check",
  configured: "Config check only",
  manual: "No API — manual",
};

const BUDGETABLE_IDS = new Set(["neon", "ai-gateway"]);

function Pill({ health }: { health: Health }) {
  const c = HEALTH_COLOR[health];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium"
      style={{ background: c.bg, color: c.fg, fontSize: "0.8125rem" }}
    >
      <span className="inline-block rounded-full" style={{ width: 6, height: 6, background: c.fg }} />
      {HEALTH_LABEL[health]}
    </span>
  );
}

function ServiceCard({
  row,
  onReview,
  onSetBudget,
}: {
  row: ServiceRow;
  onReview: (id: string) => void;
  onSetBudget: (id: string, value: number | null) => void;
}) {
  const [budgetDraft, setBudgetDraft] = useState(row.monthlyBudgetUsd?.toString() ?? "");
  const [savingBudget, setSavingBudget] = useState(false);

  const saveBudget = async () => {
    setSavingBudget(true);
    try {
      const trimmed = budgetDraft.trim();
      onSetBudget(row.id, trimmed === "" ? null : Number(trimmed));
    } finally {
      setSavingBudget(false);
    }
  };

  return (
    <div
      className="rounded-xl p-5 mb-4"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 style={{ fontSize: "1.0625rem", fontWeight: 600, color: "var(--text)" }}>{row.label}</h3>
            <span style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>{row.description}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            <Pill health={row.health} />
            <span style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>{CHECK_KIND_LABEL[row.checkKind]}</span>
          </div>
        </div>
        {row.metric && (
          <div className="text-right">
            <div style={{ fontSize: "0.75rem", color: "var(--text-light)" }}>{row.metric.label}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600, color: "var(--primary-700)" }}>{row.metric.value}</div>
          </div>
        )}
      </div>

      <p className="mt-3" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
        {row.detail}
      </p>

      <div className="mt-4 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <span style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            {row.lastReviewedAt
              ? `Marked reviewed ${row.reviewStaleDays ?? 0} day(s) ago`
              : "Never marked reviewed"}
          </span>
          <button
            type="button"
            onClick={() => onReview(row.id)}
            className="rounded-lg px-3 py-1.5 font-medium"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.8125rem" }}
          >
            Mark reviewed
          </button>
          {row.dashboardUrl && (
            <a
              href={row.dashboardUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: "0.8125rem", color: "var(--primary-700)" }}
            >
              Open vendor dashboard →
            </a>
          )}
        </div>

        {BUDGETABLE_IDS.has(row.id) && (
          <div className="flex items-center gap-2">
            <label style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>Monthly budget $</label>
            <input
              type="number"
              min="0"
              step="1"
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              placeholder="none"
              className="rounded-lg px-2 py-1 w-24"
              style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.8125rem" }}
            />
            <button
              type="button"
              onClick={saveBudget}
              disabled={savingBudget}
              className="rounded-lg px-3 py-1.5 font-medium"
              style={{ border: "1px solid var(--primary-600)", background: "var(--primary-900)", color: "#fff", fontSize: "0.875rem" }}
            >
              {savingBudget && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {savingBudget ? "Saving…" : "Save"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ServicesStatusPanel() {
  const [rows, setRows] = useState<ServiceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    if (refresh) setRefreshing(true);
    try {
      const res = await fetch(`/api/platform/services-status${refresh ? "?refresh=1" : ""}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setRows(json.data.rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load service status.");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      const res = await fetch("/api/platform/services-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const json = await res.json();
        setRows(json.data.rows);
      }
    },
    []
  );

  const onReview = (id: string) => post({ id, action: "review" });
  const onSetBudget = (id: string, value: number | null) =>
    post({ id, action: "budget", monthlyBudgetUsd: value });

  if (error) {
    return (
      <p style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>
        Could not load service status: {error}
      </p>
    );
  }

  if (!rows) {
    return <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>Loading…</p>;
  }

  const sorted = [...rows].sort((a, b) => HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health]);
  const needsAttention = sorted.filter((r) => r.health === "error" || r.health === "warning").length;

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <p style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
          {needsAttention === 0
            ? "Everything checked out."
            : `${needsAttention} service${needsAttention === 1 ? "" : "s"} worth a look.`}
        </p>
        <button
          type="button"
          onClick={() => load(true)}
          disabled={refreshing}
          className="rounded-lg px-3 py-1.5 font-medium"
          style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.8125rem" }}
        >
          {refreshing && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {refreshing ? "Refreshing…" : "Refresh checks"}
        </button>
      </div>
      {sorted.map((row) => (
        <ServiceCard key={row.id} row={row} onReview={onReview} onSetBudget={onSetBudget} />
      ))}
    </div>
  );
}
