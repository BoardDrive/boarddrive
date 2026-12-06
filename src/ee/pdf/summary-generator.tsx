import {
  Document, Page, View, Text, StyleSheet, renderToBuffer,
} from "@react-pdf/renderer";
import {
  AgendaHeader, AgendaFooter, sharedStyles, agendaColors, BODY_X_OFFSET,
} from "@/lib/pdf/agenda-pdf";
import { htmlToRunLines, runStyle, type MeetingInfo } from "@/lib/pdf/toc-generator";
import { ensureInterRegistered } from "@/lib/pdf/inter-font";

export interface SummaryItemData {
  title: string;
  /** The item's AI-generated board summary (agenda_items.item_summary).
   *  Named for the role it plays here rather than the column, so it cannot be
   *  confused with the hand-typed Private note the packet PDF renders. */
  summary: string;
  letter: string;
}

export interface SummarySectionData {
  title: string;
  isPrivate: boolean;
  items: SummaryItemData[];
}

export interface SummaryPdfOptions {
  meetingTitle: string;
  meetingDate: string;
  meetingType: string;
  meetingTime?: string;
  meetingLocation?: string;
  districtName: string;
  isBoard?: boolean;
  sections: SummarySectionData[];
  /** District logo for the header — same bytes the agenda PDF embeds
   *  (loadMeetingLogo). Omitted → the header renders without one. */
  logoBytes?: Uint8Array;
}

const s = StyleSheet.create({
  itemSummaryBlock: {
    marginTop: 2,
    marginBottom: 8,
    marginLeft: BODY_X_OFFSET,
  },
  itemSummaryLine: {
    fontSize: 10,
    color: agendaColors.gray,
    lineHeight: 1.5,
  },
  // Not shared with AgendaHeader: that header also renders the public agenda
  // PDF, which carries no AI content and should not claim to.
  provenance: {
    marginTop: -4,
    marginBottom: 12,
    textAlign: "center",
    fontSize: 8,
    fontStyle: "italic",
    color: agendaColors.gray,
  },
  boardNotice: {
    position: "absolute",
    bottom: 46,
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 9,
    fontWeight: "bold",
    color: "#CC1A1A",
    letterSpacing: 0.4,
  },
});

// Renders a Board Summary's stored HTML as bold-aware, bullet-aware lines —
// same run-line model the board-agenda PDF uses for description/motion text
// (src/ee/pdf/agenda-pdf-board.tsx), since this field became TipTap HTML
// alongside them. Legacy plain-text summaries (written before that change)
// still render correctly: htmlToRunLines treats untagged text as a single
// unbulleted line.
function SummaryText({ html }: { html: string }) {
  const lines = htmlToRunLines(html);
  if (lines.length === 0) return null;
  return (
    <View style={s.itemSummaryBlock}>
      {lines.map((line, i) => {
        const content = (
          <Text style={[s.itemSummaryLine, { marginBottom: i < lines.length - 1 ? 2 : 0 }]}>
            {line.runs.map((r, ri) => (
              <Text key={ri} style={runStyle(r)}>{r.text}</Text>
            ))}
          </Text>
        );
        if (!line.bullet) return <View key={i}>{content}</View>;
        return (
          <View key={i} style={{ flexDirection: "row", marginLeft: line.indent * 14 }} wrap={false}>
            <Text style={[s.itemSummaryLine, { width: 14 }]}>{"•"}</Text>
            <View style={{ flex: 1 }}>{content}</View>
          </View>
        );
      })}
    </View>
  );
}

function SummaryDocument({
  meetingTitle,
  meetingDate,
  meetingType,
  meetingTime,
  meetingLocation,
  districtName,
  isBoard,
  sections,
  logoBytes,
}: SummaryPdfOptions) {
  const meeting: MeetingInfo = {
    title: meetingTitle,
    type: meetingType,
    date: meetingDate,
    time: meetingTime ?? "",
    location: meetingLocation ?? "",
    districtName,
  };

  // Headed with the meeting's own title, as the agenda PDF is. The type label
  // used to go here, and since every new meeting is REGULAR that made a
  // special meeting's summary read "Regular Board Meeting — Agenda Summary".
  const title = `${meetingTitle} — Agenda Summary`;
  const visibleSections = sections.filter((s) => s.items.length > 0);

  return (
    <Document
      title={`${title} — ${meeting.districtName || "School District"}`}
      author={meeting.districtName || "School District"}
      subject="Board meeting agenda summary"
      language="en"
    >
      <Page size="LETTER" style={sharedStyles.page}>
        <AgendaHeader title={title} meeting={meeting} logoBytes={logoBytes} />
        {/* Every item body on this page was written by a model. Said once, at
            the top, rather than per item — the whole document is the summary. */}
        <Text style={s.provenance}>
          Item summaries drafted by AI from the agenda. Review before relying on them.
        </Text>

        {visibleSections.map((section) => (
          <View key={section.title}>
            <Text style={sharedStyles.sectionTitle}>
              {section.title}{section.isPrivate ? " (Private)" : ""}
            </Text>
            {section.items.map((item) => (
              <View key={item.title}>
                <View style={sharedStyles.itemRow} wrap={false}>
                  <View style={sharedStyles.itemSpacer} />
                  <Text style={sharedStyles.itemLetter}>{item.letter}</Text>
                  <Text style={sharedStyles.itemBody}>{item.title}</Text>
                </View>
                <SummaryText html={item.summary} />
              </View>
            ))}
          </View>
        ))}

        {isBoard ? (
          <Text fixed style={s.boardNotice}>
            Board Version — Contains Privileged Information
          </Text>
        ) : null}

        <AgendaFooter meeting={meeting} />
      </Page>
    </Document>
  );
}

export async function generateSummaryPdf(options: SummaryPdfOptions): Promise<Uint8Array> {
  ensureInterRegistered();
  const buf = await renderToBuffer(<SummaryDocument {...options} />);
  return new Uint8Array(buf);
}
