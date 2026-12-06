/**
 * The text sizes exported minutes use — the Google Doc, the Word file and the
 * PDF, draft and finalized alike — in points.
 *
 * Every size anywhere in the minutes is one of `MINUTES_SIZES`. Body text is
 * the smallest. The finalized editor's size picker offers all four, carried by
 * the block type (`BLOCK_POINT_SIZES`), and the letterhead's title and district
 * lines take the district's choice (`minutesHeaderSize`, `header-image.ts`).
 *
 * Paragraphs carry no space above or below. What separates them is a real
 * blank line, inserted after each one, because a blank line is something a
 * secretary can see and delete in Google Docs or Word; spacing set on the
 * paragraph is not.
 */
export const MINUTES_SIZES = [11, 13, 15, 17] as const;
export type MinutesSize = (typeof MINUTES_SIZES)[number];

/** Body text — every paragraph, list, table and motion line. */
export const MINUTES_POINT_SIZE: MinutesSize = 11;

/** Multiple of single spacing — Google Docs' own default. Word and Google
 *  Docs take it as a multiple of the font's own line height. */
export const MINUTES_LINE_HEIGHT = 1.15;

/**
 * The typeface: Google Docs' default. The finalized editor and the PDF draw it
 * with Arimo (public/fonts/arimo), which has Arial's exact metrics, where
 * Arial itself is not available.
 */
export const MINUTES_FONT = "Arial";

/** Arial's own single line, as a multiple of its size (Arimo's hhea metrics:
 *  (1854 + 434 + 67) / 2048). */
export const ARIAL_NATURAL_LINE_HEIGHT = 1.15;

/**
 * `MINUTES_LINE_HEIGHT` for a renderer that multiplies the font SIZE (CSS,
 * react-pdf), not the font's line: 1.15 × 1.15 ≈ 1.32. Without it the screen
 * and PDF set lines noticeably tighter than the same document in Google Docs.
 */
export const MINUTES_RENDERED_LINE_HEIGHT = MINUTES_LINE_HEIGHT * ARIAL_NATURAL_LINE_HEIGHT;

/** Google Docs' list positions, in points from the text's left edge: the
 *  bullet at 0.25", the text at 0.5" (Word's 360 / 720 twips). */
export const LIST_MARKER_INDENT_PT = 18;
export const LIST_TEXT_INDENT_PT = 36;

export function isMinutesSize(value: unknown): value is MinutesSize {
  return typeof value === "number" && (MINUTES_SIZES as readonly number[]).includes(value);
}

/**
 * The size each block type is written at in a finalized document. The picker
 * shows the number, not the heading level; the levels are only how the editor
 * stores a size on a block. Headings are bold in every export.
 */
export const BLOCK_POINT_SIZES = {
  paragraph: 11,
  h3: 13,
  h2: 15,
  h1: 17,
} as const satisfies Record<string, MinutesSize>;

/** What the picker offers, smallest first, with a name beside the body size. */
export const POINT_SIZE_CHOICES: readonly { type: keyof typeof BLOCK_POINT_SIZES; note?: string }[] = [
  { type: "paragraph", note: "normal text" },
  { type: "h3" },
  { type: "h2" },
  { type: "h1" },
];
