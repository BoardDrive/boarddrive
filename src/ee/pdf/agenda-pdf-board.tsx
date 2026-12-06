// React-pdf renderer for the basic board agenda PDF.
//
// Board version adds (over the public version): per-section description
// boxes, per-item recommended action boxes, item descriptions with table
// rendering, and attachment lists. Layout follows the original pdf-lib
// renderer in pdf-lib closely.
//
// Chunked rendering: when the packet generator is in "interleaved" layout,
// it renders the agenda as several separate PDFs (with attachment PDFs
// merged between them). The chunked entry point lets it skip the header
// for continuation chunks, hide section titles already shown in a prior
// chunk, and append a footer line under an item announcing that its
// attachments follow on the next page.
import {
  Document, Page, View, Text, Svg, Path, Rect, renderToBuffer,
} from "@react-pdf/renderer";
import { ensureInterRegistered } from "@/lib/pdf/inter-font";
import {
  AgendaHeader, AgendaFooter, ItemRow, splitItemTitle, agendaHeading,
  agendaColors, sharedStyles, BODY_X_OFFSET, PAGE, MARGIN, formatLongDate,
} from "@/lib/pdf/agenda-pdf";
import {
  htmlToBlocks, htmlToRunLines, runStyle,
  type RunLine, type TocSection, type MeetingInfo, type TocAttachment,
} from "@/lib/pdf/toc-generator";
import type { RecommendedActionType } from "@/lib/types";

// ── Chunk-aware types ─────────────────────────────────────────────────────

export type BoardAgendaChunkItem = TocSection["items"][number] & {
  // Render an "Attachments included on following page" footer line under
  // this item. Used for the last item in an interleaved chunk so the
  // reader knows the next pages are that item's attachments.
  showAttachmentsFollow?: boolean;
};

export type BoardAgendaChunkSection = Omit<TocSection, "items"> & {
  // Whether to draw the section title in this chunk. False for chunks
  // that continue a section already started in a prior chunk.
  showTitle?: boolean;
  items: BoardAgendaChunkItem[];
};

// ── Local constants ────────────────────────────────────────────────────────
const CALLOUT_LABEL_SIZE = 7; // pt — uppercase label inside section callout boxes
// Matches the web viewer's borderRadius: 0.5rem at 12pt body (8px ≈ 6pt).
const CALLOUT_RADIUS = 6;

const calloutLabelStyle = {
  color: agendaColors.blue,
  fontSize: CALLOUT_LABEL_SIZE,
  fontWeight: "bold" as const,
  marginBottom: 3,
  textTransform: "uppercase" as const,
  letterSpacing: 0.5,
};

/** Matches the agenda viewer labels in agenda-item.tsx / agenda-section.tsx. */
function recommendedActionLabel(type?: RecommendedActionType): string {
  if (type === "STATEMENT") return "Recommended statement";
  if (type === "ROLL_CALL") return "Roll call";
  return "Recommended action";
}

// ── Local components ───────────────────────────────────────────────────────

// Blue callout for section-level recommended action.
function SectionCalloutBox({ html, label }: { html: string; label: string }) {
  const lines = htmlToRunLines(html);
  if (lines.length === 0) return null;
  return (
    <View
      wrap={false}
      style={{
        backgroundColor: agendaColors.blueBg,
        borderRadius: CALLOUT_RADIUS,
        paddingVertical: 7,
        paddingHorizontal: 10,
        marginBottom: 10,
      }}
    >
      {label ? (
        <Text style={calloutLabelStyle}>{label}</Text>
      ) : null}
      {lines.map((line, i) => (
        <Text key={i} style={{ color: agendaColors.blueText, marginBottom: i < lines.length - 1 ? 2 : 0 }}>
          {line.bullet ? "•  " : ""}
          {line.runs.map((r, ri) => (
            <Text key={ri} style={runStyle(r)}>{r.text}</Text>
          ))}
        </Text>
      ))}
    </View>
  );
}

// Blue callout for an item's staff-recommended motion / vote / statement.
function RecommendedActionBox({
  text,
  type,
}: {
  text: string;
  type?: RecommendedActionType;
}) {
  return (
    <View
      wrap={false}
      style={{
        marginLeft: BODY_X_OFFSET,
        marginTop: 4,
        marginBottom: 4,
        backgroundColor: agendaColors.blueBg,
        borderRadius: CALLOUT_RADIUS,
        paddingVertical: 7,
        paddingHorizontal: 10,
      }}
    >
      <Text style={calloutLabelStyle}>{recommendedActionLabel(type)}</Text>
      <Text style={{ color: agendaColors.blueText }}>{text}</Text>
    </View>
  );
}

// A single description line: a bold-aware run of text, optionally bulleted
// and indented for nested lists.
function DescriptionRunLine({ line }: { line: RunLine }) {
  const content = (
    <Text style={{ color: agendaColors.gray }}>
      {line.runs.map((r, i) => (
        <Text key={i} style={runStyle(r)}>{r.text}</Text>
      ))}
    </Text>
  );
  if (!line.bullet) {
    return <View style={{ marginBottom: 2 }} wrap={false}>{content}</View>;
  }
  return (
    <View style={{ flexDirection: "row", marginLeft: line.indent * 14, marginBottom: 2 }} wrap={false}>
      <Text style={{ width: 14, color: agendaColors.gray }}>{"•"}</Text>
      <View style={{ flex: 1 }}>{content}</View>
    </View>
  );
}

// Item description text rendered flush at the item-body column. Earlier
// versions drew a 2pt gray left bar to delineate the block; that was
// dropped (matching c304fd5) since it read as visual noise next to tables.
function DescriptionTextBlock({ lines, indent = true }: { lines: RunLine[]; indent?: boolean }) {
  if (lines.length === 0) return null;
  return (
    <View style={{ marginLeft: indent ? BODY_X_OFFSET : 0, marginBottom: 4 }}>
      {lines.map((line, i) => <DescriptionRunLine key={i} line={line} />)}
    </View>
  );
}

// Available width for tables: page content width minus the body indent.
const TABLE_W = PAGE.w - MARGIN.left - MARGIN.right - BODY_X_OFFSET;
const SECTION_TABLE_W = PAGE.w - MARGIN.left - MARGIN.right;

// Flex-grid table for description tables parsed from item HTML. Header row
// gets a light fill; rows split between pages but never within a row.
function DescriptionTable({
  rows, hasHeader, indent = true,
}: { rows: string[][]; hasHeader: boolean; indent?: boolean }) {
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (cols === 0) return null;
  const tableW = indent ? TABLE_W : SECTION_TABLE_W;
  const colW = tableW / cols;

  return (
    <View
      style={{
        marginLeft: indent ? BODY_X_OFFSET : 0,
        width: tableW,
        marginBottom: 6,
        marginTop: 2,
        borderTopWidth: 0.5,
        borderLeftWidth: 0.5,
        borderColor: agendaColors.tableBorder,
      }}
    >
      {rows.map((row, r) => {
        const isHeader = hasHeader && r === 0;
        return (
          <View
            key={r}
            wrap={false}
            style={{
              flexDirection: "row",
              backgroundColor: isHeader ? agendaColors.tableBg : undefined,
            }}
          >
            {Array.from({ length: cols }, (_, c) => (
              <View
                key={c}
                style={{
                  width: colW,
                  paddingHorizontal: 4,
                  paddingVertical: 3,
                  borderRightWidth: 0.5,
                  borderBottomWidth: 0.5,
                  borderColor: agendaColors.tableBorder,
                }}
              >
                <Text style={{
                  fontSize: 10,
                  fontWeight: isHeader ? "bold" : "normal",
                  color: agendaColors.dark,
                }}>
                  {row[c] ?? ""}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

// Renders a description: walks the parsed block list (from htmlToBlocks) and
// emits text blocks or table grids in order.
function DescriptionContent({ html, indent = true }: { html: string; indent?: boolean }) {
  const blocks = htmlToBlocks(html);
  if (blocks.length === 0) return null;
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === "text"
          ? <DescriptionTextBlock key={i} lines={b.lines} indent={indent} />
          : <DescriptionTable key={i} rows={b.rows} hasHeader={b.hasHeader} indent={indent} />,
      )}
    </>
  );
}

function ItemDescription({ html }: { html: string }) {
  return <DescriptionContent html={html} />;
}

function SectionDescription({ html }: { html: string }) {
  return (
    <View style={{ marginBottom: 10 }}>
      <DescriptionContent html={html} indent={false} />
    </View>
  );
}

const privateNoteLabelStyle = {
  color: agendaColors.private,
  fontSize: CALLOUT_LABEL_SIZE,
  fontWeight: "bold" as const,
  marginBottom: 3,
  textTransform: "uppercase" as const,
  letterSpacing: 0.5,
};

function PrivateNoteBlock({ html }: { html: string }) {
  return (
    <View style={{ marginLeft: BODY_X_OFFSET, marginTop: 4, marginBottom: 4 }}>
      <Text style={privateNoteLabelStyle}>Private note</Text>
      <DescriptionContent html={html} indent={false} />
    </View>
  );
}

// Matches the web viewer attachment list tile (0.625rem ≈ 6pt).
const ATTACHMENT_TILE_RADIUS = 6;
const ATTACHMENT_ICON_SIZE = 10;

/** Lucide lock / lock-open paths — same shapes as the agenda viewer. */
function AttachmentPrivacyIcon({ locked }: { locked: boolean }) {
  const color = locked ? agendaColors.private : agendaColors.labelGray;
  return (
    <Svg width={ATTACHMENT_ICON_SIZE} height={ATTACHMENT_ICON_SIZE} viewBox="0 0 24 24">
      <Rect
        x="3"
        y="11"
        width="18"
        height="11"
        rx="2"
        ry="2"
        stroke={color}
        strokeWidth={2}
        fill="none"
      />
      <Path
        d={locked ? "M7 11V7a5 5 0 0 1 10 0v4" : "M7 11V7a5 5 0 0 1 9.9-1"}
        stroke={color}
        strokeWidth={2}
        fill="none"
      />
    </Svg>
  );
}

function AttachmentList({ attachments }: { attachments: TocAttachment[] }) {
  if (attachments.length === 0) return null;
  const last = attachments.length - 1;
  return (
    <View style={{ marginLeft: BODY_X_OFFSET, marginTop: 4, marginBottom: 4 }}>
      {attachments.map((a, i) => {
        const isFirst = i === 0;
        const isLast = i === last;
        return (
          <View
            key={i}
            wrap={false}
            style={{
              backgroundColor: a.isPrivate ? agendaColors.privateBgSoft : agendaColors.surfaceLow,
              paddingVertical: 6,
              paddingHorizontal: 9,
              borderTopWidth: isFirst ? 0 : 0.5,
              borderTopColor: "#E8E8E8",
              ...(isFirst ? {
                borderTopLeftRadius: ATTACHMENT_TILE_RADIUS,
                borderTopRightRadius: ATTACHMENT_TILE_RADIUS,
              } : {}),
              ...(isLast ? {
                borderBottomLeftRadius: ATTACHMENT_TILE_RADIUS,
                borderBottomRightRadius: ATTACHMENT_TILE_RADIUS,
              } : {}),
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <View style={{ marginTop: 1 }}>
                <AttachmentPrivacyIcon locked={!!a.isPrivate} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ color: agendaColors.dark, fontSize: 10.5 }}>{a.fileName}</Text>
                {a.description ? (
                  <Text style={{ color: agendaColors.gray, fontSize: 9.5, marginTop: 2 }}>
                    {a.description}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
}

// Italic note rendered under an item in interleaved layout to tell the
// reader the item's attachments come next in the merged packet.
function AttachmentsFollowFooter() {
  return (
    <View style={{ marginLeft: BODY_X_OFFSET, marginTop: 6, marginBottom: 4 }} wrap={false}>
      <Text style={{
        fontStyle: "italic",
        fontSize: 10,
        color: agendaColors.gray,
      }}>
        Attachments included on following page
      </Text>
    </View>
  );
}

// Thin band rendered at the top of agenda continuation pages so the reader
// can tell agenda content apart from inserted attachment PDFs in
// interleaved layout. Sized to fit inside the page's existing 50pt top
// padding so no padding adjustment is needed. Position styles live on
// the outer <View fixed> in BoardAgendaDocument; this returns the band's
// content children only. No logo: the small icon would visually push the
// title text rightward off the page-1 header's left edge. Names the meeting
// and its date, so a page among the inserted attachments can be traced back
// to its meeting; a long title is cut to one line rather than wrapping into
// the body below the band.
function CondensedAgendaHeader({
  meeting,
}: { meeting: MeetingInfo }) {
  const { title, label } = agendaHeading(meeting, "Working Agenda");
  const rest = label ? `${label} · ` : "";
  return (
    <>
      <Text style={{
        fontSize: 10,
        fontWeight: "bold",
        color: agendaColors.navy,
        // flex: 1 gives the title a fixed width to cut against; a shrinking
        // auto-width text is measured unbounded and never truncates.
        flex: 1,
        maxLines: 1,
        textOverflow: "ellipsis",
      }}>
        {title}
      </Text>
      <Text style={{ fontSize: 10, color: agendaColors.gray, flexShrink: 0 }}>
        {`${rest}${formatLongDate(meeting.date)}`}
      </Text>
    </>
  );
}

// ── Document ───────────────────────────────────────────────────────────────

function BoardAgendaDocument({
  sections, meeting, logoBytes, showHeader = true, showCondensedBand = false, pageNumbers = true,
}: {
  sections: BoardAgendaChunkSection[];
  meeting: MeetingInfo;
  logoBytes?: Uint8Array;
  showHeader?: boolean;
  showCondensedBand?: boolean;
  pageNumbers?: boolean;
}) {
  const heading = agendaHeading(meeting, "Working Agenda");
  return (
    <Document
      title={`${heading.title}${heading.label ? ` — ${heading.label}` : ""} — ${formatLongDate(meeting.date)}`}
      author={meeting.districtName || "School District"}
      subject="Working Agenda"
      language="en"
    >
      <Page size="LETTER" style={sharedStyles.page}>
        {showHeader ? (
          <AgendaHeader
            title={heading.title}
            label={heading.label}
            meeting={meeting}
            logoBytes={logoBytes}
          />
        ) : null}

        {showCondensedBand ? (
          <View
            fixed
            style={{
              position: "absolute",
              top: 16,
              left: MARGIN.left,
              right: MARGIN.right,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingBottom: 6,
              borderBottomWidth: 1,
              borderBottomColor: agendaColors.dark,
            }}
            render={({ pageNumber }) => {
              // Skip page 1 only when the full inline header is present
              // on it (chunk 0). Continuation chunks render the band on
              // every page including their own page 1.
              if (showHeader && pageNumber === 1) return null;
              return <CondensedAgendaHeader meeting={meeting} />;
            }}
          />
        ) : null}

        {sections.map((section, si) => {
          const showTitle = section.showTitle !== false;

          // Private ("Closed Session") sections: how much to show is decided
          // upstream by what the caller puts in section.items. The public
          // agenda/packet passes items: [] so only the title renders; the
          // board version passes the item listing so board members see it.
          // Render whatever items were supplied — do NOT short-circuit private
          // sections here, or the board version's closed-session listing is
          // silently dropped.
          if (section.isPrivate && !showTitle && section.items.length === 0) {
            return null;
          }

          return (
            <View key={si} style={{ marginBottom: 10 }} wrap>
              {showTitle ? (
                <Text style={sharedStyles.sectionTitle} wrap={false}>{section.title}</Text>
              ) : null}

              {showTitle && section.motion ? (
                <SectionCalloutBox html={section.motion} label="Section recommended action" />
              ) : null}
              {showTitle && section.description ? (
                <SectionDescription html={section.description} />
              ) : null}

              {section.items.map((item, ii) => {
                const { letter, body } = splitItemTitle(item.title);
                return (
                  <ItemRow key={ii} letter={letter} body={body}>
                    {item.recommendedAction ? (
                      <RecommendedActionBox
                        text={item.recommendedAction}
                        type={item.recommendedActionType}
                      />
                    ) : null}
                    {item.description ? (
                      <ItemDescription html={item.description} />
                    ) : null}
                    {item.privateNote ? (
                      <PrivateNoteBlock html={item.privateNote} />
                    ) : null}
                    {item.attachments && item.attachments.length > 0 ? (
                      <AttachmentList attachments={item.attachments} />
                    ) : null}
                    {item.showAttachmentsFollow ? (
                      <AttachmentsFollowFooter />
                    ) : null}
                  </ItemRow>
                );
              })}
            </View>
          );
        })}

        <AgendaFooter meeting={meeting} pageNumbers={pageNumbers} />
      </Page>
    </Document>
  );
}

// `pageNumbers: false` is for the board packet, which merges this agenda with
// attachments and stamps its own packet-wide count over the footer's middle.
export async function createBasicBoardAgenda(
  sections: TocSection[],
  meeting: MeetingInfo,
  logoBytes?: Uint8Array,
  options: { pageNumbers?: boolean } = {},
): Promise<Uint8Array> {
  ensureInterRegistered();
  const buf = await renderToBuffer(
    <BoardAgendaDocument
      sections={sections}
      meeting={meeting}
      logoBytes={logoBytes}
      pageNumbers={options.pageNumbers ?? true}
    />,
  );
  return new Uint8Array(buf);
}

// Render a single chunk of the board agenda for interleaved packet layouts.
// Caller supplies pre-shaped sections (with showTitle/showAttachmentsFollow
// flags set) and decides whether this chunk includes the meeting header.
// No page count of its own: a chunk's "Page 1 of 2" would be wrong in the
// packet, which stamps the packet-wide one after merging.
export async function createBoardAgendaChunk(
  sections: BoardAgendaChunkSection[],
  meeting: MeetingInfo,
  options: { showHeader: boolean; logoBytes?: Uint8Array },
): Promise<Uint8Array> {
  ensureInterRegistered();
  const buf = await renderToBuffer(
    <BoardAgendaDocument
      sections={sections}
      meeting={meeting}
      logoBytes={options.logoBytes}
      showHeader={options.showHeader}
      showCondensedBand
      pageNumbers={false}
    />,
  );
  return new Uint8Array(buf);
}
