/**
 * The PDF of minutes finalized in BoardDrive: the agenda packet's header over
 * the document the secretary edited.
 *
 * Its own small renderer rather than `htmlToRunLines` (toc-generator.ts): that
 * one flattens a description to bold/italic lines, and a finalized document is
 * typed in an editor that offers headings, underline, alignment, numbered
 * lists and tables — the same set the finalized .docx keeps (the rich mode of
 * `minutes-mode-docx.ts`). Sizes and spacing are that file's too
 * (`text-sizes.ts`): Arial's metrics at 11pt with Google Docs' 1.15 line
 * spacing, the editor's 13/15/17 on the blocks set to them, Google Docs' list
 * indents, nothing above or below a block — so the document's own blank lines
 * are the only gaps and the PDF and the Word file read alike.
 */
import React from "react";
import { Document, Page, View, Text, Image, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import { ensureArimoRegistered } from "@/lib/pdf/arimo-font";
import { agendaColors, MARGIN, PageFooter, sharedStyles } from "@/lib/pdf/agenda-pdf";

/** Every word of the minutes a secretary can edit, letterhead included — not the
 *  packet's navy. The page footer keeps the packet's gray. */
const BLACK = "#000000";
import type { MinutesLetterhead } from "@/lib/minutes/finalized-doc";
import {
  DEFAULT_MINUTES_HEADER_SIZE,
  headerImageBoxPt,
  imageSize,
  type MinutesHeaderLayout,
} from "@/lib/minutes/header-image";
import {
  BLOCK_POINT_SIZES,
  LIST_MARKER_INDENT_PT,
  LIST_TEXT_INDENT_PT,
  MINUTES_POINT_SIZE,
  MINUTES_RENDERED_LINE_HEIGHT,
  type MinutesSize,
} from "@/lib/minutes/text-sizes";

const styles = StyleSheet.create({
  page: {
    paddingTop: MARGIN.top,
    paddingBottom: MARGIN.bottom,
    paddingHorizontal: MARGIN.left,
    // Google Docs' face and line spacing (text-sizes.ts): Arimo is Arial's
    // metrics, and react-pdf multiplies the size, not the font's line.
    fontFamily: "Arimo",
    fontSize: MINUTES_POINT_SIZE,
    color: BLACK,
    lineHeight: MINUTES_RENDERED_LINE_HEIGHT,
  },
  p: { marginBottom: 0 },
  // Google Docs' list positions: the marker at 0.25", the text at 0.5".
  list: { marginLeft: LIST_MARKER_INDENT_PT },
  li: { flexDirection: "row", marginBottom: 0 },
  marker: { width: LIST_TEXT_INDENT_PT - LIST_MARKER_INDENT_PT },
  liBody: { flex: 1 },
  table: { borderTopWidth: 0.5, borderLeftWidth: 0.5, borderColor: agendaColors.divGray },
  row: { flexDirection: "row" },
  cell: {
    flex: 1,
    padding: 3,
    borderRightWidth: 0.5,
    borderBottomWidth: 0.5,
    borderColor: agendaColors.divGray,
  },
});

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

function isElement(n: ChildNode): n is Element {
  return n.type === "tag";
}

function alignOf(el: Element): "left" | "center" | "right" | "justify" | undefined {
  const m = (el.attribs?.style ?? "").match(/text-align:\s*(left|right|center|justify)/i);
  return m ? (m[1].toLowerCase() as "left" | "center" | "right" | "justify") : undefined;
}

/** `margin-left: 1.5in` → points (72 per inch); the Indent extension's output. */
function indentOf(el: Element): number {
  const m = (el.attribs?.style ?? "").match(/margin-left:\s*(\d+(?:\.\d+)?)in/i);
  return m ? Number(m[1]) * 72 : 0;
}

/** A paragraph with nothing visible in it: a blank line the author typed. */
function isBlankBlock(el: Element): boolean {
  const text = (n: ChildNode): string =>
    n.type === "text" ? n.data : isElement(n) ? n.children.map(text).join("") : "";
  return el.children.map(text).join("").trim() === "";
}

/** Inline content as nested <Text> runs, carrying bold/italic/underline. */
function inline(nodes: ChildNode[], style: InlineStyle, key: string): React.ReactNode[] {
  return nodes.flatMap((node, i): React.ReactNode[] => {
    const k = `${key}.${i}`;
    if (node.type === "text") {
      if (!node.data) return [];
      return [
        <Text
          key={k}
          style={{
            fontWeight: style.bold ? "bold" : "normal",
            fontStyle: style.italic ? "italic" : "normal",
            textDecoration: style.underline ? "underline" : "none",
          }}
        >
          {node.data}
        </Text>,
      ];
    }
    if (!isElement(node)) return [];
    const tag = node.name.toLowerCase();
    if (tag === "br") return ["\n"];
    if (tag === "strong" || tag === "b") return inline(node.children, { ...style, bold: true }, k);
    if (tag === "em" || tag === "i") return inline(node.children, { ...style, italic: true }, k);
    if (tag === "u") return inline(node.children, { ...style, underline: true }, k);
    return inline(node.children, style, k);
  });
}

const BLOCK = /^(p|h[1-6]|ul|ol|table|div|blockquote)$/i;

/** Block content: paragraphs, headings, lists and tables. */
function blocks(nodes: ChildNode[], key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Loose inline content between blocks (rare in editor output) is gathered
  // into a paragraph of its own rather than dropped.
  let loose: ChildNode[] = [];
  const flush = () => {
    if (loose.some((n) => n.type !== "text" || n.data.trim())) {
      out.push(
        <Text key={`${key}.loose${out.length}`} style={styles.p}>
          {inline(loose, {}, `${key}.l${out.length}`)}
        </Text>
      );
    }
    loose = [];
  };

  nodes.forEach((node, i) => {
    const k = `${key}.${i}`;
    if (!isElement(node) || !BLOCK.test(node.name)) {
      loose.push(node);
      return;
    }
    flush();
    const tag = node.name.toLowerCase();
    if (tag === "p") {
      out.push(
        <Text key={k} style={[styles.p, { textAlign: alignOf(node) ?? "left", marginLeft: indentOf(node) }]}>
          {isBlankBlock(node) ? "\u00A0" : inline(node.children, {}, k)}
        </Text>
      );
    } else if (/^h[1-6]$/.test(tag)) {
      // A heading is how the editor stores 13, 15 or 17pt (BLOCK_POINT_SIZES).
      const level = tag === "h1" || tag === "h2" ? tag : "h3";
      out.push(
        <Text
          key={k}
          minPresenceAhead={40}
          style={{
            fontSize: BLOCK_POINT_SIZES[level],
            fontWeight: "bold",
            textAlign: alignOf(node) ?? "left",
            marginLeft: indentOf(node),
          }}
        >
          {inline(node.children, { bold: true }, k)}
        </Text>
      );
    } else if (tag === "ul" || tag === "ol") {
      const items = node.children.filter((c): c is Element => isElement(c) && c.name === "li");
      out.push(
        <View key={k} style={[styles.list, { marginLeft: LIST_MARKER_INDENT_PT + indentOf(node) }]}>
          {items.map((li, n) => (
            <View key={`${k}.${n}`} style={styles.li} wrap={false}>
              <Text style={styles.marker}>{tag === "ol" ? `${n + 1}.` : "•"}</Text>
              <View style={styles.liBody}>{liContent(li, `${k}.${n}`)}</View>
            </View>
          ))}
        </View>
      );
    } else if (tag === "table") {
      out.push(table(node, k));
    } else {
      out.push(...blocks(node.children, k));
    }
  });
  flush();
  return out;
}

/** A list item's content: its paragraphs without their bottom gap. */
function liContent(li: Element, key: string): React.ReactNode[] {
  return li.children.flatMap((child, i): React.ReactNode[] => {
    const k = `${key}.${i}`;
    if (isElement(child) && child.name === "p") {
      return [<Text key={k}>{inline(child.children, {}, k)}</Text>];
    }
    if (isElement(child) && BLOCK.test(child.name)) return blocks([child], k);
    if (child.type === "text" && !child.data.trim()) return [];
    return [<Text key={k}>{inline([child], {}, k)}</Text>];
  });
}

function table(el: Element, key: string): React.ReactNode {
  const rows: Element[] = [];
  const collect = (node: Element) => {
    for (const c of node.children) {
      if (!isElement(c)) continue;
      if (c.name === "tr") rows.push(c);
      else if (/^(thead|tbody|tfoot)$/.test(c.name)) collect(c);
    }
  };
  collect(el);
  return (
    <View key={key} style={styles.table}>
      {rows.map((tr, r) => (
        <View key={`${key}.${r}`} style={styles.row} wrap={false}>
          {tr.children
            .filter((c): c is Element => isElement(c) && (c.name === "td" || c.name === "th"))
            .map((cell, c) => (
              <View key={`${key}.${r}.${c}`} style={styles.cell}>
                <Text style={cell.name === "th" ? { fontWeight: "bold" } : undefined}>
                  {inline(cell.children, cell.name === "th" ? { bold: true } : {}, `${key}.${r}.${c}`)}
                </Text>
              </View>
            ))}
        </View>
      ))}
    </View>
  );
}

function detectImageFormat(bytes: Uint8Array): "png" | "jpg" {
  return bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 ? "png" : "jpg";
}

/** The agenda PDF's header (`AgendaHeader`), set from the minutes' own lines. */
function Letterhead({
  letterhead,
  logoBytes,
  layout = "left",
  headSize = DEFAULT_MINUTES_HEADER_SIZE,
}: {
  letterhead: MinutesLetterhead;
  logoBytes?: Uint8Array;
  layout?: MinutesHeaderLayout;
  /** Title and district size — the district's choice, not the packet's 19/15. */
  headSize?: MinutesSize;
}) {
  const hasImage = !!logoBytes && logoBytes.length > 0;
  const size = hasImage && layout !== "left" ? imageSize(logoBytes!) : null;
  const banner = size && size.width > 0 && size.height > 0 ? headerImageBoxPt(layout as "center" | "image-only", size) : null;
  const centered = layout !== "left";
  return (
    <>
      {banner ? (
        <View style={{ alignItems: "center", marginBottom: layout === "center" ? 8 : 0 }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image
            style={{ width: banner.width, height: banner.height }}
            src={{ data: Buffer.from(logoBytes!), format: detectImageFormat(logoBytes!) }}
          />
        </View>
      ) : null}
      {/* "image-only": the banner is the title block, so the text lines go. */}
      {banner && layout === "image-only" ? null : (
        <View style={sharedStyles.header}>
          {hasImage && !centered ? (
            // eslint-disable-next-line jsx-a11y/alt-text
            <Image
              style={sharedStyles.headerLogo}
              src={{ data: Buffer.from(logoBytes!), format: detectImageFormat(logoBytes!) }}
            />
          ) : null}
          <View style={sharedStyles.headerTextCol}>
            <Text style={[sharedStyles.headerTitle, { fontSize: headSize, color: BLACK }, centered ? { textAlign: "center" } : {}]}>
              {letterhead.title}
            </Text>
            <Text style={[sharedStyles.headerDistrict, { fontSize: headSize, color: BLACK }, centered ? { textAlign: "center" } : {}]}>
              {letterhead.districtName}
            </Text>
          </View>
        </View>
      )}
      <View style={[sharedStyles.ruleDark, { borderBottomColor: BLACK }]} />
      {/* Body size, as the Word file prints them — the packet's are 12pt. */}
      <Text style={[sharedStyles.dateLine, { fontSize: MINUTES_POINT_SIZE, color: BLACK }]}>{letterhead.dateLine}</Text>
      {letterhead.timeLine ? (
        <Text style={[sharedStyles.timeLine, { fontSize: MINUTES_POINT_SIZE, color: BLACK }]}>{letterhead.timeLine}</Text>
      ) : null}
      {letterhead.locationLine ? (
        <Text style={[sharedStyles.locationLine, { fontSize: MINUTES_POINT_SIZE, color: BLACK }]}>
          {letterhead.locationLine}
        </Text>
      ) : null}
      <View style={sharedStyles.ruleSoft} />
    </>
  );
}

export async function buildFinalizedMinutesPdf(args: {
  letterhead: MinutesLetterhead;
  html: string;
  logoBytes?: Uint8Array;
  headerLayout?: MinutesHeaderLayout;
  headerSize?: MinutesSize;
}): Promise<Buffer> {
  ensureArimoRegistered();
  const doc = parseDocument(args.html, { decodeEntities: true });
  return renderToBuffer(
    <Document title={args.letterhead.title} author={args.letterhead.districtName} creator="BoardDrive">
      <Page size="LETTER" style={styles.page}>
        <Letterhead
          letterhead={args.letterhead}
          logoBytes={args.logoBytes}
          layout={args.headerLayout}
          headSize={args.headerSize}
        />
        {blocks(doc.children as ChildNode[], "b")}
        <PageFooter left={args.letterhead.districtName} right={args.letterhead.dateLine} />
      </Page>
    </Document>
  );
}
