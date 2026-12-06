"use client";

import { useEffect, useMemo, useState } from "react";

interface HelpArticleSummary {
  id: string;
  category: string;
  defaultTitle: string;
  effectiveTitle: string;
  hasOverride: boolean;
  hasVideo: boolean;
}

export function HelpArticlePicker({
  selectedId,
  onSelect,
  refreshKey,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  refreshKey: number;
}) {
  const [articles, setArticles] = useState<HelpArticleSummary[]>([]);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/platform/help-articles")
      .then((r) => r.json())
      .then((json) => setArticles(json.articles || []))
      .catch((err) => console.error("[help-article-picker] failed to load:", err))
      .finally(() => setLoaded(true));
  }, [refreshKey]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? articles.filter((a) => a.effectiveTitle.toLowerCase().includes(q))
      : articles;
    const groups = new Map<string, HelpArticleSummary[]>();
    for (const a of filtered) {
      const list = groups.get(a.category) ?? [];
      list.push(a);
      groups.set(a.category, list);
    }
    return [...groups.entries()];
  }, [articles, query]);

  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{ border: "1px solid var(--border-light)", background: "var(--card)" }}
    >
      <div className="p-2.5" style={{ borderBottom: "1px solid var(--border-light)" }}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search help topics…"
          className="w-full rounded-lg px-2.5 py-1.5"
          style={{
            border: "1px solid var(--border)",
            background: "var(--surface)",
            color: "var(--text)",
            fontSize: "0.8125rem",
          }}
        />
      </div>

      <div style={{ maxHeight: "70vh", overflowY: "auto" }}>
        {!loaded && (
          <div className="px-3 py-4" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
            Loading…
          </div>
        )}
        {loaded && grouped.length === 0 && (
          <div className="px-3 py-4" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
            No topics match &ldquo;{query}&rdquo;.
          </div>
        )}
        {grouped.map(([category, items]) => (
          <div key={category}>
            <div
              className="px-3 pt-2.5 pb-1 font-semibold uppercase"
              style={{ fontSize: "0.6875rem", letterSpacing: "0.06em", color: "var(--text-light)" }}
            >
              {category}
            </div>
            {items.map((a) => {
              const active = a.id === selectedId;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onSelect(a.id)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left"
                  style={{
                    fontSize: "0.8438rem",
                    borderLeft: `3px solid ${active ? "var(--primary-900)" : "transparent"}`,
                    background: active ? "var(--primary-50)" : "transparent",
                    color: active ? "var(--primary-900)" : "var(--text)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  <span className="flex-1 truncate">{a.effectiveTitle}</span>
                  {a.hasOverride && (
                    <span
                      className="rounded px-1.5 py-0.5 shrink-0"
                      style={{ fontSize: "0.625rem", fontWeight: 700, background: "var(--primary-100)", color: "var(--primary-800)" }}
                    >
                      Edited
                    </span>
                  )}
                  {a.hasVideo && (
                    <span
                      className="rounded px-1.5 py-0.5 shrink-0"
                      style={{ fontSize: "0.625rem", fontWeight: 700, background: "var(--accent-100)", color: "var(--accent-600)" }}
                    >
                      Video
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
