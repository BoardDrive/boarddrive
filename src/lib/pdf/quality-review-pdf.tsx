/**
 * react-pdf renderer for the AI Quality Review export.
 *
 * Letter-sized, headed and footed exactly like the agenda PDF — the shared
 * AgendaHeader (logo, title, district name, date / time / location) and
 * AgendaFooter — then summary and one section per severity listing each
 * finding (category badge + title + detail + suggested fix). Uses Inter from
 * inter-font.ts to match the agenda PDF typography.
 */
import {
  Document,
  Page,
  View,
  Text,
  StyleSheet,
  renderToBuffer,
} from "@react-pdf/renderer";
import { ensureInterRegistered } from "./inter-font";
import { AgendaHeader, AgendaFooter } from "./agenda-pdf";
import type { MeetingInfo } from "./toc-generator";

export type FeedbackSeverity = "critical" | "warning" | "suggestion";
export type FeedbackCategory =
  | "missing_info"
  | "clarity"
  | "motion_missing"
  | "consent"
  | "compliance"
  | "follow_up"
  | "attachment_context"
  | "duplication"
  | "spelling";

export interface FeedbackFinding {
  id: string;
  severity: FeedbackSeverity;
  category: FeedbackCategory;
  scope: { sectionId?: string; itemId?: string };
  title: string;
  detail: string;
  suggestedFix?: string;
}

export interface QualityReviewPdfArgs {
  meeting: MeetingInfo;
  logoBytes?: Uint8Array;
  generatedAt: string;
  model: string | null;
  summary: string;
  findings: FeedbackFinding[];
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

const styles = StyleSheet.create({
  page: {
    paddingTop: 50,
    paddingBottom: 60,
    paddingHorizontal: 46,
    fontFamily: "Inter",
    fontSize: 11,
    color: "#111",
    backgroundColor: "white",
    // Same as the agenda page, so the shared header spaces identically.
    lineHeight: 1.4,
  },
  metaMuted: { fontSize: 9, color: "#71717a", marginBottom: 18 },
  sectionLabel: {
    fontSize: 9,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: 0.6,
    color: "#52525b",
    marginBottom: 6,
  },
  summary: { fontSize: 11, lineHeight: 1.55, color: "#111", marginBottom: 18 },
  countsRow: { flexDirection: "row", gap: 16, marginBottom: 18 },
  countItem: { fontSize: 11 },
  countNumber: { fontWeight: 700 },
  severityHeader: {
    fontSize: 13,
    fontWeight: 700,
    marginTop: 14,
    marginBottom: 8,
    paddingBottom: 4,
    borderBottomWidth: 1.5,
  },
  finding: {
    paddingVertical: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: "#e4e4e7",
  },
  findingHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 6, marginBottom: 3 },
  categoryBadge: {
    fontSize: 8,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    paddingVertical: 1,
    paddingHorizontal: 4,
    borderRadius: 2,
    backgroundColor: "#f4f4f5",
    color: "#52525b",
    borderWidth: 0.5,
    borderColor: "#d4d4d8",
  },
  findingTitle: { fontSize: 11, fontWeight: 600, color: "#111" },
  findingDetail: { fontSize: 10.5, lineHeight: 1.55, color: "#27272a", marginTop: 3 },
  suggested: { fontSize: 10, lineHeight: 1.5, color: "#52525b", marginTop: 4 },
  suggestedLabel: { fontWeight: 700 },
  emptyOk: { fontSize: 12, fontWeight: 500, color: "#15803d", marginTop: 8 },
});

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

export async function renderQualityReviewPdf(args: QualityReviewPdfArgs): Promise<Buffer> {
  ensureInterRegistered();

  const grouped: Record<FeedbackSeverity, FeedbackFinding[]> = {
    critical: [],
    warning: [],
    suggestion: [],
  };
  for (const f of args.findings) grouped[f.severity].push(f);

  const counts = {
    critical: grouped.critical.length,
    warning: grouped.warning.length,
    suggestion: grouped.suggestion.length,
    total: grouped.critical.length + grouped.warning.length + grouped.suggestion.length,
  };

  // Titled the way the summary PDF is: the meeting's own title, then what
  // this document is.
  const title = `${args.meeting.title} — AI Quality Review`;
  const district = args.meeting.districtName || "School District";

  const doc = (
    <Document
      language="en-US"
      title={`${title} — ${district}`}
      author={district}
    >
      <Page size="LETTER" style={styles.page}>
        <AgendaHeader title={title} meeting={args.meeting} logoBytes={args.logoBytes} />
        <Text style={styles.metaMuted}>
          Generated {formatTimestamp(args.generatedAt)}
          {args.model ? ` · ${args.model}` : ""}
        </Text>

        {args.summary ? (
          <>
            <Text style={styles.sectionLabel}>Summary</Text>
            <Text style={styles.summary}>{args.summary}</Text>
          </>
        ) : null}

        <Text style={styles.sectionLabel}>Findings</Text>
        <View style={styles.countsRow}>
          {SEVERITY_ORDER.map((sev) => (
            <Text key={sev} style={styles.countItem}>
              <Text style={[styles.countNumber, { color: SEVERITY_COLOR[sev] }]}>
                {counts[sev]}
              </Text>
              {` ${SEVERITY_LABEL[sev].toLowerCase()}`}
            </Text>
          ))}
        </View>

        {counts.total === 0 ? (
          <Text style={styles.emptyOk}>No issues flagged. The agenda looks clean.</Text>
        ) : (
          SEVERITY_ORDER.map((sev) => {
            const findings = grouped[sev];
            if (findings.length === 0) return null;
            return (
              <View key={sev}>
                <Text
                  style={[
                    styles.severityHeader,
                    { color: SEVERITY_COLOR[sev], borderBottomColor: SEVERITY_COLOR[sev] },
                  ]}
                >
                  {SEVERITY_LABEL[sev]} ({findings.length})
                </Text>
                {findings.map((f) => (
                  <View key={f.id} style={styles.finding} wrap={false}>
                    <View style={styles.findingHeader}>
                      <Text style={styles.categoryBadge}>{CATEGORY_LABEL[f.category]}</Text>
                      <Text style={styles.findingTitle}>{f.title}</Text>
                    </View>
                    <Text style={styles.findingDetail}>{f.detail}</Text>
                    {f.suggestedFix ? (
                      <Text style={styles.suggested}>
                        <Text style={styles.suggestedLabel}>Suggested fix: </Text>
                        {f.suggestedFix}
                      </Text>
                    ) : null}
                  </View>
                ))}
              </View>
            );
          })
        )}
        <AgendaFooter meeting={args.meeting} />
      </Page>
    </Document>
  );

  return renderToBuffer(doc);
}
