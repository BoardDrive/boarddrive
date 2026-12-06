"use client";

import { useEffect, useState } from "react";
import { useRole } from "@/lib/role-context";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";

interface InsightsPayload {
  retentionDays: number;
  summary: { total: number; askers: number; unanswered: number };
  rows: {
    question: string;
    role: string;
    route: string | null;
    answered: boolean;
    askedAt: string;
  }[];
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Client twin of the Help Insights page — used inside the settings modal. */
export default function HelpInsightsClient() {
  const { tenantSlug } = useRole();
  const [data, setData] = useState<InsightsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One paint for the whole panel: the folder mark holds the space until
  // there is something to show, and holds itself long enough not to blink.
  // See settings-panel-loading.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(data !== null);

  useEffect(() => {
    let cancelled = false;
    const prefix = tenantSlug ? `/${tenantSlug}` : "";
    fetch(`${prefix}/api/admin/help-insights`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed to load help insights");
        const json = (await res.json()) as { data: InsightsPayload };
        return json.data;
      })
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load");
      });
    return () => {
      cancelled = true;
    };
  }, [tenantSlug]);

  if (error) {
    return (
      <div className="px-4 py-8 text-sm" style={{ color: "var(--danger)" }}>
        {error}
      </div>
    );
  }

  if (loadPending || !data) {
    return <SettingsPanelLoading visible={loaderVisible} label="Loading help insights" />;
  }

  const { summary, rows, retentionDays } = data;

  // md:pt-5, not the pt-3 the other panels use: this heading is text-2xl rather
  // than their clamped 2.25rem, so it needs more above it to land on the same
  // line as the rail entry that opened it.
  return (
    <div className="mx-auto max-w-4xl px-4 pt-8 md:pt-5 pb-8 md:pb-10">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight" style={{ color: "var(--text)" }}>
          Help insights
        </h1>
        <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
          What your staff asked the help assistant. Questions are kept for {retentionDays} days,
          then deleted.
        </p>
      </header>

      <div className="mb-8 grid grid-cols-3 gap-3">
        {[
          { label: "Questions asked", value: summary.total },
          { label: "People asking", value: summary.askers },
          { label: "Not covered", value: summary.unanswered },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-lg border px-4 py-3"
            style={{ borderColor: "var(--border)", background: "var(--card)" }}
          >
            <div className="text-2xl font-semibold" style={{ color: "var(--text)" }}>
              {stat.value}
            </div>
            <div className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
              {stat.label}
            </div>
          </div>
        ))}
      </div>

      {summary.unanswered > 0 && (
        <p
          className="mb-6 rounded-lg border px-4 py-3 text-sm"
          style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text-muted)" }}
        >
          <strong className="font-semibold" style={{ color: "var(--text)" }}>
            {summary.unanswered}
          </strong>{" "}
          question{summary.unanswered === 1 ? " was" : "s were"} not covered by the guides.
        </p>
      )}

      {rows.length === 0 ? (
        <p
          className="rounded-lg border px-4 py-10 text-center text-sm"
          style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--text-muted)" }}
        >
          No questions yet. They&apos;ll appear here once your staff start using the help panel.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border" style={{ borderColor: "var(--border)" }}>
          <table className="w-full text-left text-sm">
            <thead
              className="border-b text-xs uppercase tracking-wide"
              style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text-muted)" }}
            >
              <tr>
                <th className="px-4 py-2.5 font-semibold">Question</th>
                <th className="px-4 py-2.5 font-semibold">Role</th>
                <th className="px-4 py-2.5 font-semibold">Where</th>
                <th className="px-4 py-2.5 font-semibold">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b last:border-0" style={{ borderColor: "var(--border)" }}>
                  <td className="px-4 py-2.5" style={{ color: "var(--text)" }}>
                    {row.question}
                    {!row.answered && (
                      <span className="ml-2 rounded-full bg-warning-bg px-2 py-0.5 text-xs text-warning">
                        not covered
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5" style={{ color: "var(--text-muted)" }}>
                    {row.role}
                  </td>
                  <td className="px-4 py-2.5" style={{ color: "var(--text-muted)" }}>
                    {row.route ?? "—"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5" style={{ color: "var(--text-muted)" }}>
                    {formatWhen(row.askedAt)}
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
