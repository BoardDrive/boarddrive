import type { AgendaItem, Attachment, Role, Section } from "@/lib/types";
import { splitTitle } from "@/lib/agenda-titles";

/**
 * One column width for the whole reading surface — section header, items,
 * motions and attachment lists all share it. Capping individual paragraphs
 * instead leaves every element with a different right edge, which reads as a
 * layout bug rather than as a deliberate measure. rem (not ch) so the measure
 * doesn't change with the title's larger font-size.
 *
 * Widened from 48rem when the attachment rows grew a right-hand action rail
 * (the robot button that opens a file's AI summary — see agenda-item.tsx).
 * That rail takes its width out of the filename's, so at the old measure a
 * long filename truncated noticeably earlier than it used to. 62rem is ~29%
 * wider, which buys the rail back and then some without pushing prose past a
 * comfortable line length.
 */
export const PROSE_MEASURE = "62rem";

/**
 * Layout rhythm for gutters / padding in the reading column (and the pager).
 * Kept separate from {@link READING_TYPE}: type is absolute rem; this only
 * scales spacing. A± still rides `<html>` font-size, so rem spacing follows it.
 */
export const TYPE_SCALE = 1.25;

/**
 * Named reading hierarchy for the immersive content pane (not the sidebar).
 *
 * Absolute rem at the default root (16px → 26 / 22 / 18 / 12), as set in
 * Inter. A± scales rem via `<html>` font-size — do not multiply these by
 * {@link TYPE_SCALE}. The reading column sets `--reading-scale` from the
 * district's font (`viewerFontScale`) so other faces read at the same size.
 * Sidebar stays plain UI rem; description HTML rides `.agenda-prose` under
 * whatever `body` size the parent sets.
 */
export const READING_TYPE = {
  /** Section `<h2>` — 26px on every viewport. */
  sectionTitle: 1.625,
  /** Item `<h3>` and the letter prefix beside it — 22px. */
  itemTitle: 1.375,
  /** Descriptions, motions, private notes — 18px. */
  body: 1.125,
  /** Uppercase eyebrows and privacy chips — 12px, always in {@link LABEL_FONT}. */
  label: 0.75,
} as const;

export type ReadingTypeRole = keyof typeof READING_TYPE;

/**
 * The Notes layout's measure (viewer-font.ts, `usesNotesLayout`): about 70
 * characters a line at body size, where {@link PROSE_MEASURE} runs past 100.
 * A narrow column is most of what makes that layout read calmly.
 */
export const NOTES_MEASURE = "42.5rem";

/**
 * The Notes column's left margin: centred in the pane, but never further from
 * the sidebar than a 6rem (~96px) gap to the hanging item letters. Past that
 * the spare width goes to the right — on a wide monitor, centring left ~400px
 * of empty space between the navigation and the text.
 *
 * The column already sits inside `notesSideRem()` padding (4.25rem on
 * desktop) and its letters hang 2.5rem into it, so a 6rem gap is a 4.25rem
 * margin. Percentages in a margin resolve against the containing block's
 * width, which is what makes `(100% - measure) / 2` the centred offset. Rem
 * throughout, so A± moves the column with the text.
 */
export const NOTES_COLUMN_MARGIN_LEFT = `max(0px, min((100% - ${NOTES_MEASURE}) / 2, 4.25rem))`;

/**
 * The Notes layout's type, in the same units as {@link READING_TYPE}. The
 * steps are wider than the standard layout's (a 31px section title over 18px
 * body) because Notes drops the rules and tints that otherwise carry the
 * hierarchy, and its labels are sentence case in the reading face rather than
 * spaced Inter capitals.
 */
export const NOTES_TYPE = {
  sectionTitle: 1.9375,
  itemTitle: 1.3125,
  body: 1.125,
  label: 0.875,
  fileName: 1,
  fileDescription: 0.9375,
} as const;

/** `font-size` for a Notes role; every one is in the district face, so all scale. */
export function notesSize(role: keyof typeof NOTES_TYPE): string {
  return `calc(${NOTES_TYPE[role]}rem * var(--reading-scale, 1))`;
}

/**
 * The face of the small uppercase labels (Recommended action, Private note,
 * Board only). They stay in Inter whatever face the district reads in:
 * spaced small capitals hold up better in a sans beside serif text, and they
 * are UI chrome, like the pager.
 */
export const LABEL_FONT = "var(--font-inter), system-ui, sans-serif";

/**
 * `font-size` for a reading role (A± is on `<html>`). Text in the district's
 * face also takes the column's `--reading-scale`; labels are always Inter, so
 * they don't.
 */
export function readingSize(role: ReadingTypeRole): string {
  if (role === "label") return `${READING_TYPE.label}rem`;
  return `calc(${READING_TYPE[role]}rem * var(--reading-scale, 1))`;
}

/**
 * Shared colour tokens for the viewer shell. Kept as one object so the sidebar
 * and the content pane cannot drift to different greys — the soft page ground
 * is painted ONCE on the shell and everything else stays transparent over it.
 */
export const VIEWER_TOKENS = {
  shellBg: "var(--surface)",
  sidebarBg: "var(--card)",
  tocFg: "var(--text-muted)",
  tocFgActive: "var(--primary-900)",
  tocActiveBg: "var(--surface-container-low, #f1f4f6)",
  tocDivider: "var(--border-light, #e6e7ea)",
  hoverBg: "rgba(0,32,69,0.04)",
  sidebarFloatShadow: "0 1px 2px rgba(0,32,69,0.04), 0 8px 24px rgba(0,32,69,0.07)",
} as const;

/** Roles allowed to see a section's recommended action and private description. */
const BOARD_ROLES: readonly string[] = [
  "SUPERUSER",
  "PLATFORM_ADMIN",
  "ADMIN",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
];

export function isBoardRole(role: Role): boolean {
  return BOARD_ROLES.includes(role);
}

/** READER is authenticated but their UI matches the unauthenticated PUBLIC view. */
export function isPublicRole(role: Role): boolean {
  return role === "PUBLIC" || role === "READER";
}

export function formatDateShort(dateStr: string) {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
    month: "numeric",
    day: "numeric",
    year: "2-digit",
  });
}

export function hasRealContent(html: string | null | undefined): boolean {
  return !!html?.replace(/<[^>]*>/g, "").trim();
}

/**
 * Delegates to `splitTitle` (the same parser every write path uses to derive
 * a title's name) instead of a separately hand-rolled regex. The old regex
 * here only matched a single `[A-Z]` letter, so any section past 26 items —
 * whose letters roll over to "AA.", "AB.", ... — silently lost its prefix on
 * this page while every other reader of the same title kept it.
 */
export function extractItemPrefix(title: string): { prefix: string; rest: string } {
  const { prefix, name } = splitTitle(title);
  return { prefix: prefix ? `${prefix}.` : "", rest: name };
}

/**
 * Status/role gate for agenda items — the layer that never changes while the
 * page is open. The separate private-content gate below DOES change (the
 * Board view / Public view toggle), so the two are applied at different points:
 * this one when the section list is derived, that one at render time.
 */
export function itemVisibleToRole(
  item: AgendaItem,
  role: Role,
  meetingStatus: string,
): boolean {
  if (isPublicRole(role) && meetingStatus !== "PUBLISHED" && item.status !== "READY_TO_PUBLISH") {
    return false;
  }
  return true;
}

/**
 * Which of a section's items are visible right now — private items dropped
 * unless the reader can see private content and isn't looking at the public
 * preview, and everything dropped for a private section in preview. Shared
 * between AgendaSection (what it renders) and the viewer shell (whether the
 * section rendered anything at all, e.g. to decide if the end-of-section
 * pager needs its own top rule).
 */
export function visibleSectionItems(
  section: Section,
  canSeePrivate: boolean,
  agendaPreviewing: boolean,
): AgendaItem[] {
  if (section.isPrivate && agendaPreviewing) return [];
  if (canSeePrivate && !agendaPreviewing) return section.items;
  return section.items.filter((i) => !i.isPrivate);
}

/** Whether a section's recommended-action tile renders right now. */
export function sectionShowsMotion(
  section: Section,
  role: Role,
  agendaPreviewing: boolean,
): boolean {
  return hasRealContent(section.motion) && !agendaPreviewing && isBoardRole(role);
}

export function buildVisibleSections(
  sections: Section[],
  role: Role,
  meetingStatus: string,
): Section[] {
  const publicView = isPublicRole(role);
  return sections.map((section) => ({
    ...section,
    items:
      publicView && section.isPrivate
        ? []
        : (section.items ?? []).filter((item) => itemVisibleToRole(item, role, meetingStatus)),
  }));
}

/**
 * HTML paste attachments are board-only by design — never shown to public or
 * staff (matches the render route's role gate, so we don't display entries that
 * would 404 on click).
 */
export function attachmentsVisibleToRole(
  item: AgendaItem,
  role: Role,
): Attachment[] {
  const noHtmlPastes = (a: Attachment) => a.mimeType !== "text/html-snippet";
  if (isPublicRole(role)) return item.attachments.filter((a) => !a.isPrivate && noHtmlPastes(a));
  if (role === "STAFF") return item.attachments.filter(noHtmlPastes);
  return item.attachments;
}
