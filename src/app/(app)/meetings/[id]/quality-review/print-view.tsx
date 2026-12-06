"use client";

import { useMemo } from "react";

type FeedbackSeverity = "critical" | "warning" | "suggestion";
type FeedbackCategory =
  | "missing_info"
  | "clarity"
  | "motion_missing"
  | "consent"
  | "compliance"
  | "follow_up"
  | "attachment_context"
  | "duplication"
  | "spelling";

interface FeedbackFinding {
  id: string;
  severity: FeedbackSeverity;
  category: FeedbackCategory;
  scope: { sectionId?: string; itemId?: string };
  title: string;
  detail: string;
  suggestedFix?: string;
}

interface MeetingFeedback {
  summary: string;
  findings: FeedbackFinding[];
}

export interface FeedbackResponse {
  meetingId: string;
  content: MeetingFeedback;
  model: string | null;
  generatedAt: string;
}

interface Props {
  meetingTitle: string;
  meetingDate: string;
  data: FeedbackResponse | null;
}

const SEVERITY_LABEL: Record<FeedbackSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  suggestion: "Suggestion",
};

const SEVERITY_COLOR: Record<FeedbackSeverity, string> = {
  critical: "#b91c1c",
  warning: "#b45309",
  suggestion: "#1e40af",
};

const CATEGORY_LABEL: Record<FeedbackCategory, string> = {
  missing_info: "Missing info",
  clarity: "Clarity",
  motion_missing: "Missing motion",
  consent: "Consent agenda",
  compliance: "Compliance",
  follow_up: "Follow-up",
  attachment_context: "Attachment context",
  duplication: "Duplication",
  spelling: "Spelling & grammar",
};

const SEVERITY_ORDER: FeedbackSeverity[] = ["critical", "warning", "suggestion"];

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr + "T00:00:00").toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export default function QualityReviewPrintView({ meetingTitle, meetingDate, data }: Props) {
  const grouped = useMemo(() => {
    const out: Record<FeedbackSeverity, FeedbackFinding[]> = {
      critical: [],
      warning: [],
      suggestion: [],
    };
    if (!data) return out;
    for (const f of data.content.findings) out[f.severity].push(f);
    return out;
  }, [data]);

  const counts = {
    critical: grouped.critical.length,
    warning: grouped.warning.length,
    suggestion: grouped.suggestion.length,
    total: grouped.critical.length + grouped.warning.length + grouped.suggestion.length,
  };

  return (
    <div
      style={{
        background: "white",
        color: "#111",
        minHeight: "100vh",
        padding: "32px 24px",
        fontFamily: "var(--font-display), system-ui, -apple-system, sans-serif",
      }}
    >
      <div style={{ maxWidth: 880, margin: "0 auto" }}>
        {/* Print toolbar — hidden when printing */}
        <div className="qr-toolbar" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            onClick={() => window.print()}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              background: "#1e3a8a",
              color: "white",
              fontSize: "0.9375rem",
              border: 0,
              cursor: "pointer",
            }}
          >
            Print
          </button>
          <button
            type="button"
            onClick={() => window.close()}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              background: "#f4f4f5",
              color: "#111",
              fontSize: "0.9375rem",
              border: "1px solid #d4d4d8",
              cursor: "pointer",
            }}
          >
            Close
          </button>
        </div>

        {/* Title block */}
        <h1 style={{ fontSize: "1.75rem", fontWeight: 700, lineHeight: 1.2, marginBottom: 6 }}>
          AI Quality Review
        </h1>
        <p style={{ color: "#52525b", marginBottom: 4 }}>
          {meetingTitle} — {formatDate(meetingDate)}
        </p>
        {data && (
          <p style={{ color: "#71717a", fontSize: "0.875rem", marginBottom: 24 }}>
            Generated {formatTimestamp(data.generatedAt)}
            {data.model ? ` · ${data.model}` : ""}
          </p>
        )}

        {!data && (
          <p style={{ color: "#71717a", fontSize: "1rem" }}>
            No quality review has been generated for this meeting yet.
          </p>
        )}

        {data && (
          <>
            {/* Summary */}
            {data.content.summary && (
              <section style={{ marginBottom: 24 }}>
                <h2 style={{ fontSize: "0.875rem", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: "#52525b", marginBottom: 8 }}>
                  Summary
                </h2>
                <p style={{ fontSize: "1rem", lineHeight: 1.6, color: "#111" }}>
                  {data.content.summary}
                </p>
              </section>
            )}

            {/* Counts */}
            <section style={{ marginBottom: 24 }}>
              <h2 style={{ fontSize: "0.875rem", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: "#52525b", marginBottom: 8 }}>
                Findings
              </h2>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {SEVERITY_ORDER.map((sev) => (
                  <span key={sev} style={{ fontSize: "0.9375rem", color: "#111" }}>
                    <strong style={{ color: SEVERITY_COLOR[sev] }}>{counts[sev]}</strong>{" "}
                    {SEVERITY_LABEL[sev].toLowerCase()}
                  </span>
                ))}
              </div>
            </section>

            {counts.total === 0 ? (
              <p style={{ color: "#15803d", fontWeight: 500 }}>No issues flagged. The agenda looks clean.</p>
            ) : (
              SEVERITY_ORDER.map((sev) => {
                const findings = grouped[sev];
                if (findings.length === 0) return null;
                return (
                  <section key={sev} style={{ marginBottom: 24 }}>
                    <h3
                      style={{
                        fontSize: "1.125rem",
                        fontWeight: 700,
                        color: SEVERITY_COLOR[sev],
                        marginBottom: 12,
                        paddingBottom: 6,
                        borderBottom: `2px solid ${SEVERITY_COLOR[sev]}`,
                      }}
                    >
                      {SEVERITY_LABEL[sev]} ({findings.length})
                    </h3>
                    <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                      {findings.map((f) => (
                        <li
                          key={f.id}
                          style={{
                            padding: "12px 0",
                            borderBottom: "1px solid #e4e4e7",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                            <span
                              style={{
                                fontSize: "0.6875rem",
                                fontWeight: 600,
                                textTransform: "uppercase",
                                letterSpacing: "0.06em",
                                padding: "2px 6px",
                                borderRadius: 4,
                                background: "#f4f4f5",
                                color: "#52525b",
                                border: "1px solid #d4d4d8",
                              }}
                            >
                              {CATEGORY_LABEL[f.category]}
                            </span>
                            <span style={{ fontSize: "1rem", fontWeight: 600, color: "#111" }}>{f.title}</span>
                          </div>
                          <p style={{ fontSize: "0.9375rem", lineHeight: 1.55, color: "#27272a", margin: "4px 0 0" }}>
                            {f.detail}
                          </p>
                          {f.suggestedFix && (
                            <p style={{ fontSize: "0.875rem", lineHeight: 1.5, color: "#52525b", margin: "6px 0 0" }}>
                              <strong>Suggested fix: </strong>
                              {f.suggestedFix}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })
            )}
          </>
        )}

        <style>{`
          @media print {
            .qr-toolbar { display: none !important; }
            body { background: white !important; }
          }
        `}</style>
      </div>
    </div>
  );
}
