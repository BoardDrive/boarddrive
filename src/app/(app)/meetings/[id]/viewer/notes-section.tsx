"use client";

import type { ReactNode, Ref } from "react";
import { Globe, Lock } from "lucide-react";
import type { AgendaItem, Attachment, Role, Section } from "@/lib/types";
import DescriptionView from "@/components/description-view";
import Expandable from "./expandable";
import { useIsMobile } from "@/lib/use-is-mobile";
import { useRole } from "@/lib/role-context";
import { docAccessUrlFor } from "@/lib/docaccess";
import {
  AttachmentSummaryButton,
  openAttachmentFromClick,
  recommendedActionLabel,
} from "./agenda-item";
import {
  attachmentsVisibleToRole,
  extractItemPrefix,
  hasRealContent,
  isBoardRole,
  NOTES_COLUMN_MARGIN_LEFT,
  NOTES_MEASURE,
  notesSize,
  sectionShowsMotion,
  visibleSectionItems,
} from "./shared";
import { HOVER_LIFT } from "@/components/ui/button";

/**
 * The Notes layout of one agenda section — what the viewer renders instead of
 * AgendaSection's body when the district picks "Notes" as its agenda font
 * (`usesNotesLayout`). Same data, same visibility rules; only the
 * presentation differs:
 *
 * - one column at {@link NOTES_MEASURE}, centred up to a capped gap from the
 *   sidebar ({@link NOTES_COLUMN_MARGIN_LEFT}), no rules between items
 * - item letters hang in the left margin, set like the title they belong to,
 *   and the section header starts at the same edge
 * - labels are sentence case: red for the recommended action (which also
 *   gets a pale blue highlighter), grey "Public description", burgundy
 *   "Private note" / "Board only"
 * - each file is a tile — globe or lock, name and Summary on one line, the
 *   description full width under it — filed under the block it belongs to:
 *   public files under the public description, board-only files under the
 *   private note
 */

interface NotesSectionProps {
  section: Section;
  role: Role;
  canSeePrivate: boolean;
  agendaPreviewing: boolean;
  /** Left/right padding, in rem — the caller's gutter. */
  horizontalGutterRem: number;
  aiAttachmentSummaryEnabled: boolean;
  docAccessActive: boolean;
  onOpenAttachment: (attachment: Attachment) => void;
  headerRef: Ref<HTMLDivElement>;
  /** Minutes Mode is open and minuting this item: outline it in green. */
  minutesActiveItemId?: string | null;
  /** Minutes Mode is minuting the section's own notes/motion: outline its heading. */
  minutesSectionActive?: boolean;
}

/**
 * How far the item letters hang left of the text column, in rem. The section
 * header starts at the same place, so "4. Action Items" and "A. Roll Call"
 * share one left edge. Wide enough for a two-letter prefix ("AA.").
 */
const HANG_REM = 2.5;

/** Room kept left of the column on desktop so the hang never clips. */
const LETTER_GUTTER_REM = 4.25;

/**
 * Side padding of the Notes column, in rem. Shared with the viewer's sticky
 * pager so the capsule lines up with the column above it.
 */
export function notesSideRem(horizontalGutterRem: number, isMobile: boolean): number {
  return isMobile ? horizontalGutterRem : Math.max(horizontalGutterRem, LETTER_GUTTER_REM);
}

/** A paragraph with nothing in it but spaces or line breaks — what the editor
 *  saves for a blank line. */
const EMPTY_PARAGRAPH = /<p(?:\s[^>]*)?>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/p>/gi;

/**
 * `.notes-mark` highlights paragraphs, but a motion saved as bare text has
 * none; give it one. Empty paragraphs are dropped first: highlighted, each one
 * is a stray blue sliver (a blank line typed after the motion). The input is
 * already sanitized, and none of this adds markup of its own.
 */
export function asParagraphs(html: string): string {
  const trimmed = html.replace(EMPTY_PARAGRAPH, "").trim();
  return /<(p|ul|ol|h[1-6]|div|table|blockquote)\b/i.test(trimmed) ? trimmed : `<p>${trimmed}</p>`;
}

function LockGlyph() {
  return (
    <Lock
      aria-hidden
      className="shrink-0"
      style={{ width: "0.8125rem", height: "0.8125rem" }}
      strokeWidth={2.4}
    />
  );
}

function BlockLabel({ color, lock, children }: { color: string; lock?: boolean; children: ReactNode }) {
  return (
    <p
      className="flex items-center gap-1.5"
      style={{ margin: 0, color, fontSize: notesSize("label"), fontWeight: 700 }}
    >
      {lock && <LockGlyph />}
      {children}
    </p>
  );
}

/**
 * One file: a globe (public) or lock (board only) and the name on the first
 * line, the description under it up to two lines, and the Summary button as a
 * square on the right: one line tall for a bare name, two lines' tall when a
 * description sits under it, centred vertically. The name's button stretches over
 * the whole tile (`after:inset-0`), so a click anywhere opens the file while
 * Summary, stacked above it, stays its own target.
 */
function FileTile({
  attachment,
  boardOnly,
  summaryEnabled,
  docAccessUrl,
  onOpen,
}: {
  attachment: Attachment;
  boardOnly: boolean;
  summaryEnabled: boolean;
  docAccessUrl: string | null;
  onOpen: (attachment: Attachment) => void;
}) {
  const description = hasRealContent(attachment.description) ? attachment.description : null;
  const showSummary = summaryEnabled && !!attachment.aiSummary?.trim();
  const Icon = boardOnly ? Lock : Globe;
  return (
    <div
      className={`relative flex items-stretch rounded-[0.625rem] ${attachment.id ? HOVER_LIFT : "transition-colors"} ${
        attachment.id ? (boardOnly ? "hover:bg-[var(--private-bg)]" : "hover:bg-[var(--surface)]") : ""
      }`}
      style={{
        border: `1px solid ${boardOnly ? "var(--notes-private-border)" : "var(--border-light)"}`,
        background: boardOnly ? "var(--private-bg-soft)" : "var(--card)",
        padding: "0.6875rem 1rem 0.75rem 0.875rem",
        gap: "0.75rem",
      }}
    >
      <div className="min-w-0 flex-1 flex flex-col" style={{ gap: "0.25rem" }}>
        <div className="flex items-center gap-2.5 min-w-0">
          <Icon
            aria-hidden
            className="shrink-0"
            style={{
              width: "1rem",
              height: "1rem",
              color: boardOnly ? "var(--private)" : "var(--text-light)",
            }}
            strokeWidth={1.9}
          />
          <button
            type="button"
            data-docaccess-url={docAccessUrl ?? undefined}
            onClick={(e) => openAttachmentFromClick(e, attachment, docAccessUrl, onOpen)}
            title={attachment.fileName}
            className="min-w-0 flex-1 truncate text-left after:absolute after:inset-0 after:rounded-[0.625rem] after:content-['']"
            style={{
              color: "var(--text)",
              fontSize: notesSize("fileName"),
              fontWeight: 650,
              lineHeight: 1.35,
              cursor: attachment.id ? "pointer" : "default",
            }}
          >
            {attachment.fileName}
            {boardOnly && <span className="sr-only"> (board only)</span>}
          </button>
        </div>
        {description && (
          <p
            style={{
              margin: 0,
              color: "var(--text-reading)",
              fontSize: notesSize("fileDescription"),
              lineHeight: 1.5,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {description}
          </p>
        )}
      </div>
      {showSummary && (
        // Stretches to the text column's height so the square sits centred.
        <div className="relative z-10 shrink-0 flex items-center">
          <AttachmentSummaryButton
            attachment={attachment}
            boardOnly={boardOnly}
            t={1}
            twoLine={!!description}
            variant="notes"
          />
        </div>
      )}
    </div>
  );
}

function NotesItem({
  item,
  isFirst,
  role,
  showBoardOnly,
  canSeePrivate,
  aiAttachmentSummaryEnabled,
  docAccessActive,
  onOpenAttachment,
  minutesActive,
}: {
  item: AgendaItem;
  isFirst: boolean;
  role: Role;
  showBoardOnly: boolean;
  canSeePrivate: boolean;
  aiAttachmentSummaryEnabled: boolean;
  docAccessActive: boolean;
  onOpenAttachment: (attachment: Attachment) => void;
  /** Minutes Mode is minuting this item. */
  minutesActive: boolean;
}) {
  const isMobile = useIsMobile();
  const { tenantSlug } = useRole();
  const urlPrefix = tenantSlug ? `/${tenantSlug}` : "";

  const files = attachmentsVisibleToRole(item, role);
  const publicFiles = files.filter((a) => !a.isPrivate);
  const privateFiles = showBoardOnly ? files.filter((a) => a.isPrivate) : [];
  const { prefix: letter, rest: title } = extractItemPrefix(item.title);
  const showMotion = showBoardOnly && !!item.recommendedAction;
  const hasDescription = hasRealContent(item.description);
  const note = showBoardOnly && item.aiSummary ? item.aiSummary : null;
  // A board member previewing "Public view" gets no summary buttons, matching
  // what an anonymous reader is served (see AgendaItemView).
  const summaryEnabled = aiAttachmentSummaryEnabled && !(canSeePrivate && !showBoardOnly);

  const tile = (att: Attachment, boardOnly: boolean) => (
    <FileTile
      key={att.id ?? att.fileName}
      attachment={att}
      boardOnly={boardOnly}
      summaryEnabled={summaryEnabled}
      docAccessUrl={docAccessActive && !boardOnly ? docAccessUrlFor(att, urlPrefix) : null}
      onOpen={onOpenAttachment}
    />
  );
  const fileList = (list: Attachment[], boardOnly: boolean) =>
    list.length > 0 && (
      <div className="flex flex-col" style={{ gap: "0.5rem", marginTop: "0.375rem" }}>
        {list.map((att) => tile(att, boardOnly))}
      </div>
    );

  return (
    <div
      id={`item-${item.id}`}
      data-item-id={item.id}
      className="relative flex flex-col"
      style={{
        gap: "1.125rem",
        paddingTop: isFirst ? 0 : "1.75rem",
        paddingBottom: "2.25rem",
        // Scrolled to the top (Minutes Mode picking it), leave room for the
        // green outline, which reaches 0.875rem above a first item.
        scrollMarginTop: "1.25rem",
      }}
    >
      {/* The item Minutes Mode is minuting: a green outline drawn inside the
          item's own padding (and round its hanging letter), so turning it on
          and off moves nothing. Matches the green fill on its minutes tile. */}
      {minutesActive && (
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-xl"
          style={{
            top: isFirst ? "-0.875rem" : "0.875rem",
            bottom: "1.25rem",
            left: isMobile ? "-0.75rem" : `-${HANG_REM + 0.875}rem`,
            right: "-0.875rem",
            border: "2px solid var(--notes-active-border)",
          }}
        />
      )}
      {!isMobile && letter && (
        <span
          aria-hidden
          className="absolute"
          style={{
            left: `-${HANG_REM}rem`,
            top: isFirst ? 0 : "1.75rem",
            color: "var(--text)",
            fontSize: notesSize("itemTitle"),
            fontWeight: 700,
            letterSpacing: "-0.008em",
            lineHeight: 1.35,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {letter}
        </span>
      )}
      <h3
        style={{
          margin: 0,
          color: "var(--text)",
          fontSize: notesSize("itemTitle"),
          fontWeight: 700,
          letterSpacing: "-0.008em",
          lineHeight: 1.35,
        }}
      >
        {isMobile && letter && (
          <span aria-hidden style={{ marginRight: "0.4em" }}>
            {letter}
          </span>
        )}
        {title}
      </h3>

      {showMotion && (
        <div data-tour="meeting-recommended-action" className="flex flex-col" style={{ gap: "0.375rem" }}>
          {/* Locked: a recommended action is board-only (showMotion needs
              showBoardOnly), like the private note below. */}
          <BlockLabel color="var(--notes-accent)" lock>
            {recommendedActionLabel(item.recommendedActionType)}
          </BlockLabel>
          <p
            className="whitespace-pre-wrap"
            style={{ margin: 0, color: "var(--text)", fontSize: notesSize("body"), lineHeight: 1.65, fontWeight: 550 }}
          >
            <span
              style={{
                background: "var(--notes-mark)",
                padding: "1px 3px",
                margin: "0 -3px",
                borderRadius: "3px",
                WebkitBoxDecorationBreak: "clone",
                boxDecorationBreak: "clone",
              }}
            >
              {item.recommendedAction}
            </span>
          </p>
        </div>
      )}

      {(hasDescription || publicFiles.length > 0) && (
        <div className="flex flex-col" style={{ gap: "0.375rem" }}>
          {/* The label exists to tell public from private, so it shows only
              when there is private content on screen to tell it from. */}
          {showBoardOnly && (
            <BlockLabel color="var(--text-light)">
              {hasDescription ? "Public description" : "Public files"}
            </BlockLabel>
          )}
          {hasDescription && (
            <div style={{ color: "var(--text-reading)", lineHeight: 1.7 }}>
              <Expandable contentKey={item.description ?? ""} fontSize={notesSize("body")} className="agenda-prose">
                {(p) => <DescriptionView html={item.description ?? ""} {...p} />}
              </Expandable>
            </div>
          )}
          {fileList(publicFiles, false)}
        </div>
      )}

      {(note || privateFiles.length > 0) && (
        <div data-tour="meeting-ai-summary" className="flex flex-col" style={{ gap: "0.375rem" }}>
          <BlockLabel color="var(--private)" lock>
            {note ? "Private note" : "Board only"}
          </BlockLabel>
          {note && (
            <div style={{ color: "var(--text-reading)", lineHeight: 1.7 }}>
              <Expandable contentKey={note} fontSize={notesSize("body")} className="agenda-prose">
                {(p) => <DescriptionView html={note} {...p} />}
              </Expandable>
            </div>
          )}
          {fileList(privateFiles, true)}
        </div>
      )}
    </div>
  );
}

export default function NotesSection({
  section,
  role,
  canSeePrivate,
  agendaPreviewing,
  horizontalGutterRem,
  aiAttachmentSummaryEnabled,
  docAccessActive,
  onOpenAttachment,
  headerRef,
  minutesActiveItemId = null,
  minutesSectionActive = false,
}: NotesSectionProps) {
  const isMobile = useIsMobile();
  const showBoardOnly = canSeePrivate && !agendaPreviewing;
  const showSectionMotion = sectionShowsMotion(section, role, agendaPreviewing);
  const showSectionDescription =
    hasRealContent(section.description) && (!section.descriptionIsPrivate || isBoardRole(role));
  const items = visibleSectionItems(section, canSeePrivate, agendaPreviewing);

  // Desktop keeps room on the left for the hanging item letters even when the
  // pane is narrow (Minutes Mode docked beside it).
  const sideRem = notesSideRem(horizontalGutterRem, isMobile);

  return (
    <div
      style={{
        padding: isMobile ? `1.25rem ${sideRem}rem 0.5rem` : `2.75rem ${sideRem}rem 0`,
        display: "flow-root",
      }}
    >
      <div style={{ maxWidth: NOTES_MEASURE, marginLeft: NOTES_COLUMN_MARGIN_LEFT }}>
        {/* Heading and section motion together, so Minutes Mode can outline
            them as one block when the section's own notes are being minuted.
            flow-root keeps the last block's bottom margin inside this box —
            collapsed through it, the outline's bottom edge cut the motion. */}
        <div className="relative flow-root">
          {minutesSectionActive && (
            <span
              aria-hidden
              className="pointer-events-none absolute rounded-xl"
              style={{
                top: "-0.875rem",
                // Inside the last block's bottom margin, like an item's outline.
                bottom: `${(showSectionMotion || !isMobile ? 3 : 2) - 1}rem`,
                left: isMobile ? "-0.75rem" : `-${HANG_REM + 0.875}rem`,
                right: "-0.875rem",
                border: "2px solid var(--notes-active-border)",
              }}
            />
          )}
          <div
            ref={headerRef}
            style={{
              // Full section rhythm before items; tighter when the section
              // motion sits right under the title/description (same 1.125rem
              // step as between blocks on an item).
              marginBottom: showSectionMotion ? "1.125rem" : isMobile ? "2rem" : "3rem",
              marginLeft: isMobile ? 0 : `-${HANG_REM}rem`,
            }}
          >
            {section.isPrivate && canSeePrivate && (
              <div style={{ marginBottom: "0.5rem" }}>
                <BlockLabel color="var(--private)" lock>
                  Board only
                </BlockLabel>
              </div>
            )}
            <h2
              style={{
                margin: 0,
                color: "var(--text)",
                fontSize: notesSize("sectionTitle"),
                fontWeight: 750,
                letterSpacing: "-0.015em",
                lineHeight: 1.2,
              }}
            >
              {section.title}
            </h2>
            {showSectionDescription && (
              <DescriptionView
                html={section.description ?? ""}
                className="agenda-prose"
                style={{
                  color: "var(--text-reading)",
                  fontSize: notesSize("body"),
                  lineHeight: "1.7",
                  marginTop: "0.875rem",
                }}
              />
            )}
          </div>

          {showSectionMotion && (
            <div
              className="flex flex-col"
              style={{
                gap: "0.375rem",
                marginBottom: "3rem",
                marginLeft: isMobile ? 0 : `-${HANG_REM}rem`,
              }}
            >
              <BlockLabel color="var(--notes-accent)" lock>
                Section recommended action
              </BlockLabel>
              {/* The same line-hugging highlighter as an item's motion. This one
                  is HTML, so `.notes-mark` (globals.css) paints each paragraph. */}
              <DescriptionView
                html={asParagraphs(section.motion ?? "")}
                className="agenda-prose notes-mark"
                style={{
                  color: "var(--text)",
                  fontSize: notesSize("body"),
                  lineHeight: "1.65",
                  fontWeight: 550,
                }}
              />
            </div>
          )}
        </div>

        {items.length === 0 && (
          <p style={{ margin: 0, color: "var(--text-light)", fontSize: notesSize("itemTitle"), fontWeight: 650 }}>
            No agenda items
          </p>
        )}
        {items.map((item, idx) => (
          <NotesItem
            key={item.id}
            item={item}
            isFirst={idx === 0}
            role={role}
            showBoardOnly={showBoardOnly}
            canSeePrivate={canSeePrivate}
            aiAttachmentSummaryEnabled={aiAttachmentSummaryEnabled}
            docAccessActive={docAccessActive}
            onOpenAttachment={onOpenAttachment}
            minutesActive={item.id === minutesActiveItemId}
          />
        ))}
      </div>
    </div>
  );
}
