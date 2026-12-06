/**
 * The Minute Maker shelf's two downloads, as PDFs:
 *
 *   AI minutes  every entry of the latest run at its fullest — the "Full
 *               discussion" version where the run wrote three, else the one
 *               summary it wrote — with its motions, votes, public comment
 *               and follow-ups, in agenda order.
 *   Transcript  the verbatim transcript the run read, as timestamped lines.
 *
 * Headed and footed like the agenda PDF (AgendaHeader / AgendaFooter), in
 * Inter, like the Quality Review export. Both are working documents for the
 * secretary, not minutes: each says so under its title.
 */
import { Document, Page, View, Text, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import { ensureInterRegistered } from "@/lib/pdf/inter-font";
import { AgendaHeader, AgendaFooter } from "@/lib/pdf/agenda-pdf";
import type { MeetingInfo } from "@/lib/pdf/toc-generator";
import { formatClock, type TranscriptLine } from "@/lib/minutes-source-window";
import { formatGeneratedDate } from "@/lib/minutes-generated-date";
import type { MinutesAgendaItem } from "@/ee/ai/minutes-shared";
import type { ItemVersions } from "@/ee/minutes/tiers";

// ── Model ────────────────────────────────────────────────────────────

/** One stored entry, as `minutesOutputFromJobResult` returns it. */
export type AiMinutesEntry = MinutesAgendaItem & { versions?: ItemVersions | null };

export interface AiMinutesPdfEntry {
  /** The agenda item's own title; null for a section's own block. */
  title: string | null;
  /** The fullest prose the run wrote for it, or "" when it wrote none. */
  text: string;
  /** The run found a vote here but no discussion. */
  motionOnly: boolean;
  motions: MinutesAgendaItem["motions"];
  publicComments: MinutesAgendaItem["publicComments"];
  followUp: MinutesAgendaItem["followUp"];
}

export interface AiMinutesPdfSection {
  title: string;
  entries: AiMinutesPdfEntry[];
}

interface AgendaShape {
  sections: { id: string; title: string; items: { id: string; title: string }[] }[];
}

/** The fullest version of an entry's prose. */
function fullText(entry: AiMinutesEntry): string {
  if (entry.versions) return entry.versions.discussion || entry.versions.summary || entry.versions.topic;
  return entry.summary ?? "";
}

/**
 * The run's entries placed under the agenda's sections, in agenda order: a
 * section's own block first, then its items. The agenda's titles are used,
 * not the model's wording. An entry the agenda cannot place (an item since
 * deleted, a single-pass run that named none) goes under "Other business" at
 * the end, in the order the run wrote it. Sections with nothing are left out.
 */
export function aiMinutesSections(entries: readonly AiMinutesEntry[], agenda: AgendaShape): AiMinutesPdfSection[] {
  const itemAt = new Map<string, { s: number; i: number; title: string }>();
  const sectionAt = new Map<string, number>();
  agenda.sections.forEach((section, s) => {
    sectionAt.set(section.id, s);
    section.items.forEach((item, i) => itemAt.set(item.id, { s, i, title: item.title }));
  });

  const placed: { s: number; order: number; seq: number; entry: AiMinutesPdfEntry }[] = [];
  const other: AiMinutesPdfEntry[] = [];
  entries.forEach((entry, seq) => {
    const item = entry.agendaItemId ? itemAt.get(entry.agendaItemId) : undefined;
    const sectionIdx = !item && entry.sectionId ? sectionAt.get(entry.sectionId) : undefined;
    const pdfEntry: AiMinutesPdfEntry = {
      title: item ? item.title : sectionIdx !== undefined ? null : entry.title,
      text: fullText(entry),
      motionOnly: entry.versions === null,
      motions: entry.motions ?? [],
      publicComments: entry.publicComments ?? [],
      followUp: entry.followUp ?? [],
    };
    if (item) placed.push({ s: item.s, order: item.i, seq, entry: pdfEntry });
    else if (sectionIdx !== undefined) placed.push({ s: sectionIdx, order: -1, seq, entry: pdfEntry });
    else other.push(pdfEntry);
  });

  placed.sort((a, b) => a.s - b.s || a.order - b.order || a.seq - b.seq);
  const out: AiMinutesPdfSection[] = [];
  let lastSection = -1;
  for (const p of placed) {
    if (p.s === lastSection) out[out.length - 1].entries.push(p.entry);
    else out.push({ title: agenda.sections[p.s].title, entries: [p.entry] });
    lastSection = p.s;
  }
  if (other.length > 0) out.push({ title: "Other business", entries: other });
  return out;
}

// ── Rendering ────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  page: {
    paddingTop: 50,
    paddingBottom: 60,
    paddingHorizontal: 46,
    fontFamily: "Inter",
    fontSize: 11,
    color: "#111",
    backgroundColor: "white",
    lineHeight: 1.4,
  },
  meta: { fontSize: 9, color: "#71717a", marginBottom: 4 },
  caveat: { fontSize: 9, color: "#71717a", marginBottom: 16 },
  section: {
    fontSize: 12.5,
    fontWeight: 700,
    color: "#0f172a",
    marginTop: 14,
    marginBottom: 6,
    paddingBottom: 3,
    borderBottomWidth: 1,
    borderBottomColor: "#cbd5e1",
  },
  entry: { marginBottom: 10 },
  entryTitle: { fontSize: 11, fontWeight: 600, marginBottom: 3 },
  body: { fontSize: 10.5, lineHeight: 1.55, color: "#27272a" },
  muted: { fontSize: 10, color: "#71717a", fontStyle: "italic" },
  label: {
    fontSize: 8.5,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    color: "#52525b",
    marginTop: 6,
    marginBottom: 2,
  },
  motion: { marginTop: 4, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: "#cbd5e1" },
  motionText: { fontSize: 10.5, fontStyle: "italic", lineHeight: 1.5 },
  small: { fontSize: 9.5, color: "#52525b", lineHeight: 1.45 },
  bullet: { fontSize: 10, lineHeight: 1.45, color: "#27272a" },
  line: { flexDirection: "row", gap: 8, marginBottom: 3 },
  stamp: { width: 42, fontSize: 9, color: "#71717a", paddingTop: 1 },
  lineText: { flex: 1, fontSize: 10, lineHeight: 1.45, color: "#27272a" },
  speaker: { fontWeight: 600 },
});

function header(title: string, meeting: MeetingInfo) {
  const district = meeting.districtName || "School District";
  return { full: `${meeting.title} — ${title}`, docTitle: `${meeting.title} — ${title} — ${district}`, district };
}

export interface AiMinutesPdfArgs {
  meeting: MeetingInfo;
  logoBytes?: Uint8Array;
  generatedAt: Date | string;
  model: string | null;
  sections: AiMinutesPdfSection[];
}

export async function buildAiMinutesPdf(args: AiMinutesPdfArgs): Promise<Buffer> {
  ensureInterRegistered();
  const h = header("AI Minutes", args.meeting);
  const doc = (
    <Document language="en-US" title={h.docTitle} author={h.district}>
      <Page size="LETTER" style={styles.page}>
        <AgendaHeader title={h.full} meeting={args.meeting} logoBytes={args.logoBytes} />
        <Text style={styles.meta}>
          Generated {formatGeneratedDate(args.generatedAt)}
          {args.model ? ` · ${args.model}` : ""}
        </Text>
        <Text style={styles.caveat}>
          AI-generated draft from the meeting recording, at its fullest version. Not approved minutes.
        </Text>
        {args.sections.length === 0 && <Text style={styles.muted}>This run has no entries.</Text>}
        {args.sections.map((section, s) => (
          <View key={s}>
            <Text style={styles.section} minPresenceAhead={40}>
              {section.title}
            </Text>
            {section.entries.map((entry, e) => (
              <View key={e} style={styles.entry}>
                {entry.title && (
                  <Text style={styles.entryTitle} minPresenceAhead={30}>
                    {entry.title}
                  </Text>
                )}
                {entry.text ? (
                  <Text style={styles.body}>{entry.text}</Text>
                ) : entry.motionOnly ? (
                  <Text style={styles.muted}>No discussion recorded, only the motion.</Text>
                ) : null}
                {entry.motions.map((m, k) => (
                  <View key={k} style={styles.motion} wrap={false}>
                    <Text style={styles.motionText}>“{m.text}”</Text>
                    {(m.movedBy || m.secondedBy) && (
                      <Text style={styles.small}>
                        {[m.movedBy && `Moved by ${m.movedBy}`, m.secondedBy && `Seconded by ${m.secondedBy}`]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    )}
                    {m.voteResult && (
                      <Text style={styles.small}>
                        {m.voteResult.votesFor > m.voteResult.votesAgainst ? "Passed" : "Failed"}{" "}
                        {m.voteResult.votesFor}–{m.voteResult.votesAgainst}–{m.voteResult.abstentions}
                        {m.voteResult.individualVotes?.length
                          ? ` · ${m.voteResult.individualVotes.map((v) => `${v.memberName} ${v.vote}`).join(", ")}`
                          : ""}
                      </Text>
                    )}
                  </View>
                ))}
                {entry.publicComments.length > 0 && (
                  <>
                    <Text style={styles.label}>Public comment</Text>
                    {entry.publicComments.map((c, k) => (
                      <Text key={k} style={styles.bullet}>
                        • {c.speaker ? `${c.speaker}: ` : ""}
                        {c.summary}
                      </Text>
                    ))}
                  </>
                )}
                {entry.followUp.length > 0 && (
                  <>
                    <Text style={styles.label}>Follow-up</Text>
                    {entry.followUp.map((f, k) => (
                      <Text key={k} style={styles.bullet}>
                        • {f.description}
                        {f.assignedTo ? ` — ${f.assignedTo}` : ""}
                        {f.dueDate ? ` (by ${f.dueDate})` : ""}
                      </Text>
                    ))}
                  </>
                )}
              </View>
            ))}
          </View>
        ))}
        <AgendaFooter meeting={args.meeting} />
      </Page>
    </Document>
  );
  return renderToBuffer(doc);
}

export interface TranscriptPdfArgs {
  meeting: MeetingInfo;
  logoBytes?: Uint8Array;
  createdAt: Date | string;
  lines: TranscriptLine[];
  /** Added to every stamp — the YouTube timing fix, so the times match the
   *  video the secretary hears (0 for anything else). */
  offsetMs: number;
}

export async function buildTranscriptPdf(args: TranscriptPdfArgs): Promise<Buffer> {
  ensureInterRegistered();
  const h = header("Transcript", args.meeting);
  const doc = (
    <Document language="en-US" title={h.docTitle} author={h.district}>
      <Page size="LETTER" style={styles.page}>
        <AgendaHeader title={h.full} meeting={args.meeting} logoBytes={args.logoBytes} />
        <Text style={styles.meta}>Transcribed {formatGeneratedDate(args.createdAt)}</Text>
        <Text style={styles.caveat}>
          Verbatim machine transcript of the recording, closed session included. It may contain errors.
        </Text>
        {args.lines.length === 0 && <Text style={styles.muted}>This transcript has no timed lines.</Text>}
        {args.lines.map((line, i) => (
          <View key={i} style={styles.line} wrap={false}>
            <Text style={styles.stamp}>{formatClock(Math.max(0, line.startMs + args.offsetMs))}</Text>
            <Text style={styles.lineText}>
              {line.speaker ? <Text style={styles.speaker}>{line.speaker}: </Text> : null}
              {line.text}
            </Text>
          </View>
        ))}
        <AgendaFooter meeting={args.meeting} />
      </Page>
    </Document>
  );
  return renderToBuffer(doc);
}
