// React-pdf renderer for the basic public agenda PDF, plus shared layout
// components/styles consumed by the EE board agenda generator.
//
// Layout follows the original pdf-lib renderer in toc-generator.ts closely
// (identical margins, colors, font sizes) so the new output is comparable
// against historical exports — the visible difference is the typeface
// (Inter, registered via inter-font.ts) and the absence of WinAnsi
// sanitization.
import type { ReactNode } from "react";
import {
  Document, Page, View, Text, Image, StyleSheet, renderToBuffer,
} from "@react-pdf/renderer";
import type { Style } from "@react-pdf/types";
import { ensureInterRegistered } from "./inter-font";
import type { TocSection, MeetingInfo } from "./toc-generator";

// ── Theme (mirrors the existing rgb() palette in toc-generator.ts) ─────────
export const agendaColors = {
  navy:      "#0F1729",
  dark:      "#262626",
  gray:      "#595959",
  lightGray: "#A6A6A6",
  divGray:   "#D1D1D1",
  labelGray: "#6B6B6B",
  teal:      "#059666",
  tealBg:    "#E5F9F2",
  tealText:  "#065F46",
  blue:      "#2563EB",
  blueBg:    "#EFF6FF",
  blueText:  "#0F37A1",
  tableBg:   "#F2F4F6",
  tableBorder: "#B3B7BB",
  surfaceLow: "#F1F4F6",
  privateBgSoft: "#FDF1F4",
  private: "#9F1239",
} as const;

// ── Layout constants (match toc-generator.ts pageW/pageH/lm/rm) ────────────
export const PAGE = { w: 612, h: 792 } as const;
export const MARGIN = { left: 46, right: 46, top: 50, bottom: 60 } as const;

// Font sizes (match toc-generator.ts BODY_FONT/HEAD_FONT/SUB_HEAD/etc.)
const SIZE = {
  body: 12,
  head: 19,
  sub:  15,
  foot: 8,
} as const;

const LETTER_W = 18;       // reserved width for "A." prefix
const ITEM_INDENT = 28;    // left indent of letter prefix
export const BODY_X_OFFSET = ITEM_INDENT + LETTER_W; // 46pt — content blocks under an item indent to here

// ── Shared StyleSheet ──────────────────────────────────────────────────────
export const sharedStyles = StyleSheet.create({
  page: {
    paddingTop:    MARGIN.top,
    paddingBottom: MARGIN.bottom,
    paddingHorizontal: MARGIN.left,
    fontFamily: "Inter",
    fontSize:   SIZE.body,
    color:      agendaColors.dark,
    lineHeight: 1.4,
  },

  // Header
  header:        { flexDirection: "row", marginBottom: 6 },
  headerLogo:    { height: 48, maxWidth: 144, objectFit: "contain", marginRight: 12 },
  headerTextCol: { flex: 1 },
  headerLabel:   { fontSize: 10, fontWeight: "bold", color: agendaColors.gray, letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 2 },
  headerTitle:   { fontSize: SIZE.head, fontWeight: "bold", color: agendaColors.navy, letterSpacing: -0.3, lineHeight: 1.25 },
  headerDistrict:{ fontSize: SIZE.sub,  fontWeight: "bold", color: agendaColors.navy, marginTop: 4 },

  // Header rules
  ruleDark: { borderBottomWidth: 1,   borderBottomColor: agendaColors.dark,    marginTop: 8, marginBottom: 10 },
  ruleSoft: { borderBottomWidth: 0.5, borderBottomColor: agendaColors.divGray, marginTop: 4, marginBottom: 14 },

  // Date / time / location stack
  dateLine:     { fontSize: SIZE.body, fontWeight: "bold", color: agendaColors.dark, marginBottom: 2 },
  timeLine:     { fontSize: SIZE.body, color: agendaColors.dark, marginBottom: 2 },
  locationLine: { fontSize: SIZE.body, color: agendaColors.dark, marginBottom: 2 },

  // Section title
  sectionTitle: { fontSize: SIZE.body, fontWeight: "bold", color: agendaColors.dark, marginTop: 8, marginBottom: 4 },

  // Item row: [spacer 28pt] [letter 18pt] [body flex] — body starts at 46pt
  itemRow:    { flexDirection: "row", marginBottom: 4 },
  itemSpacer: { width: ITEM_INDENT },
  itemLetter: { width: LETTER_W, color: agendaColors.dark },
  itemBody:   { flex: 1, color: agendaColors.dark },

  // Footer (fixed, repeats on every page)
  footer: {
    position: "absolute",
    bottom: 30,
    left:   MARGIN.left,
    right:  MARGIN.right,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: SIZE.foot,
    // Was lightGray (#A6A6A6 ≈ 2.3:1 on white — fails WCAG 1.4.3); gray is ~7:1.
    color: agendaColors.gray,
  },
  footerRule: {
    position: "absolute",
    bottom: 48,
    left:   MARGIN.left,
    right:  MARGIN.right,
    borderBottomWidth: 0.5,
    borderBottomColor: agendaColors.divGray,
  },
});

// ── Shared components ──────────────────────────────────────────────────────

export interface AgendaHeaderProps {
  title: string;
  /** Small line above the title naming the kind of document ("Working Agenda"). */
  label?: string;
  meeting: MeetingInfo;
  logoBytes?: Uint8Array;
}

/**
 * Heading and label for an agenda's header. The meeting's own title leads, so
 * two printouts dated the same day (a board meeting and a committee meeting)
 * can't be mistaken for each other; the document kind drops to the label. A
 * meeting with no title keeps the old fixed heading.
 */
export function agendaHeading(
  meeting: Pick<MeetingInfo, "title">,
  kind: string,
): { title: string; label?: string } {
  const title = meeting.title?.trim();
  return title ? { title, label: kind } : { title: `Board of Education ${kind}` };
}

export function AgendaHeader({ title, label, meeting, logoBytes }: AgendaHeaderProps) {
  // react-pdf accepts a Buffer/Uint8Array via { data, format }; PNG/JPEG only.
  // We attempt both formats by passing the raw bytes — react-pdf detects.
  const logoSrc = logoBytes
    ? { data: Buffer.from(logoBytes), format: detectImageFormat(logoBytes) }
    : null;

  return (
    <>
      <View style={sharedStyles.header}>
        {logoSrc ? (
          // eslint-disable-next-line jsx-a11y/alt-text
          <Image style={sharedStyles.headerLogo} src={logoSrc} />
        ) : null}
        <View style={sharedStyles.headerTextCol}>
          {label ? <Text style={sharedStyles.headerLabel}>{label}</Text> : null}
          <Text style={sharedStyles.headerTitle}>{title}</Text>
          <Text style={sharedStyles.headerDistrict}>
            {meeting.districtName || "School District"}
          </Text>
        </View>
      </View>

      <View style={sharedStyles.ruleDark} />

      <Text style={sharedStyles.dateLine}>{formatLongDate(meeting.date)}</Text>
      {meeting.time     ? <Text style={sharedStyles.timeLine}>{meeting.time}</Text>         : null}
      {meeting.location ? <Text style={sharedStyles.locationLine}>{meeting.location}</Text> : null}

      <View style={sharedStyles.ruleSoft} />
    </>
  );
}

// Top edge of the footer row. Anchored from the top rather than by `bottom`:
// in react-pdf 4.5 a `render` view positioned by `bottom` is laid out off the
// page and never drawn. Puts the text where `bottom: 30` always did.
const FOOTER_TOP = PAGE.h - 40;

// Baseline of the footer text, in PDF points from the bottom edge. The board
// packet stamps its packet-wide page number here with pdf-lib, after merging,
// so the stamp lines up with the district name and date beside it.
export const FOOTER_BASELINE_Y = 32;

export interface PageFooterProps {
  left: string;
  right: string;
  /**
   * "Page N of M" between the two. Off only for a document that is merged into
   * a larger one (the board packet), whose own count would be wrong there —
   * the merger stamps the real one.
   */
  pageNumbers?: boolean;
}

/** Rule plus a district / page count / date row, repeated on every page. */
export function PageFooter({ left, right, pageNumbers = true }: PageFooterProps) {
  // One line per cell: a long meeting title is cut with an ellipsis rather
  // than wrapping into the page-number cell or off the bottom of the page.
  const cell = { flex: 1, maxLines: 1, textOverflow: "ellipsis" } as const;
  return (
    <>
      <View fixed style={sharedStyles.footerRule} />
      <View
        fixed
        style={{ ...sharedStyles.footer, bottom: undefined, top: FOOTER_TOP }}
        // totalPages is passed to a View's render too; the types only name it on Text.
        render={(props) => {
          const { pageNumber, totalPages } = props as typeof props & { totalPages: number };
          return (
            <>
              <Text style={cell}>{left}</Text>
              <Text style={{ ...cell, textAlign: "center" }}>
                {pageNumbers ? `Page ${pageNumber} of ${totalPages}` : ""}
              </Text>
              <Text style={{ ...cell, textAlign: "right" }}>{right}</Text>
            </>
          );
        }}
      />
    </>
  );
}

export interface AgendaFooterProps {
  meeting: MeetingInfo;
  pageNumbers?: boolean;
}

// The meeting title rather than the district on the left, so a page separated
// from its packet still says which meeting it belongs to. The district is in
// the page-1 header.
export function AgendaFooter({ meeting, pageNumbers }: AgendaFooterProps) {
  return (
    <PageFooter
      left={meeting.title?.trim() || meeting.districtName || "School District"}
      right={formatLongDate(meeting.date)}
      pageNumbers={pageNumbers}
    />
  );
}

// Letter-prefixed item row used by both public and board agendas. The
// `children` slot renders below the title row at the same indent (used by
// the board version for description / recommended action / attachments).
export function ItemRow({
  letter, body, bodyStyle, children,
}: { letter: string; body: string; bodyStyle?: Style; children?: ReactNode }) {
  return (
    <View style={{ marginBottom: 4 }}>
      <View style={sharedStyles.itemRow} wrap={false}>
        <View style={sharedStyles.itemSpacer} />
        <Text style={sharedStyles.itemLetter}>{letter}</Text>
        <Text style={[sharedStyles.itemBody, ...(bodyStyle ? [bodyStyle] : [])]}>{body}</Text>
      </View>
      {children}
    </View>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────

export function formatLongDate(dateStr: string): string {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

// Detect PNG vs JPEG from the magic header bytes. react-pdf needs the format
// hint when given a raw Buffer.
function detectImageFormat(bytes: Uint8Array): "png" | "jpg" {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return "png";
  }
  return "jpg";
}

// Split "A. Item title" → { letter: "A.", body: "Item title" }
export function splitItemTitle(title: string): { letter: string; body: string } {
  const m = title.match(/^([A-Z]\.|[A-Z]\.\d+\.|\d+(?:\.\d+)?\.)\s+([\s\S]*)/);
  if (m) return { letter: m[1], body: m[2] };
  return { letter: "", body: title };
}

// ── Public agenda document ─────────────────────────────────────────────────

function PublicAgendaDocument({
  sections, meeting, logoBytes,
}: { sections: TocSection[]; meeting: MeetingInfo; logoBytes?: Uint8Array }) {
  // Public version: private sections show title only (no items).
  const publicSections = sections.map((s) => s.isPrivate ? { ...s, items: [] } : s);
  const heading = agendaHeading(meeting, "Meeting Notice & Agenda");

  return (
    <Document
      title={`${heading.title}${heading.label ? ` — ${heading.label}` : ""} — ${formatLongDate(meeting.date)}`}
      author={meeting.districtName || "School District"}
      subject="Meeting Notice & Agenda"
      language="en"
    >
      <Page size="LETTER" style={sharedStyles.page}>
        <AgendaHeader
          title={heading.title}
          label={heading.label}
          meeting={meeting}
          logoBytes={logoBytes}
        />

        {publicSections.map((section, si) => (
          <View key={si} style={{ marginBottom: 8 }} wrap>
            <Text style={sharedStyles.sectionTitle} wrap={false}>{section.title}</Text>
            {section.items.map((item, ii) => {
              const { letter, body } = splitItemTitle(item.title);
              return <ItemRow key={ii} letter={letter} body={body} />;
            })}
          </View>
        ))}

        <AgendaFooter meeting={meeting} />
      </Page>
    </Document>
  );
}

// Legacy react-pdf renderer. Produces an untagged PDF (no structure tree), kept
// as a safe fallback for the tagged renderer below.
async function createBasicPublicAgendaLegacy(
  sections: TocSection[],
  meeting: MeetingInfo,
  logoBytes?: Uint8Array,
): Promise<Uint8Array> {
  ensureInterRegistered();
  const buf = await renderToBuffer(
    <PublicAgendaDocument sections={sections} meeting={meeting} logoBytes={logoBytes} />,
  );
  return new Uint8Array(buf);
}

// Public entry point. Renders a tagged (Section 508 / PDF-UA) agenda via pdfkit
// so screen readers get headings, list semantics, and a defined reading order.
// On any failure it falls back to the legacy react-pdf renderer so a download
// never 500s. The tagged module is imported lazily so even a load-time failure
// (e.g. a missing font asset) is caught by the same fallback.
export async function createBasicPublicAgenda(
  sections: TocSection[],
  meeting: MeetingInfo,
  logoBytes?: Uint8Array,
): Promise<Uint8Array> {
  try {
    const { createTaggedPublicAgenda } = await import("./agenda-pdf-tagged");
    return await createTaggedPublicAgenda(sections, meeting, logoBytes);
  } catch (err) {
    console.error("[pdf/agenda] tagged renderer failed; falling back to react-pdf:", err);
    return createBasicPublicAgendaLegacy(sections, meeting, logoBytes);
  }
}
