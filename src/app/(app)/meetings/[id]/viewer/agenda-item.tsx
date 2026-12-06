"use client";

import { Fragment, useState, type MouseEvent } from "react";
import { Bot, File as FileIcon, Lock, Summary, X } from "lucide-react";
import type { AgendaItem, Attachment, Role } from "@/lib/types";
import DescriptionView from "@/components/description-view";
import Expandable from "./expandable";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useIsMobile } from "@/lib/use-is-mobile";
import {
  attachmentsVisibleToRole,
  extractItemPrefix,
  hasRealContent,
  LABEL_FONT,
  readingSize,
} from "./shared";
import AttachmentSummaryTileButton from "@/components/attachment-summary-tile-button";
import { isExternalLink } from "@/lib/storage/file-ref";
import { docAccessUrlFor } from "@/lib/docaccess";
import { useRole } from "@/lib/role-context";

export function recommendedActionLabel(type: AgendaItem["recommendedActionType"]) {
  if (type === "STATEMENT") return "Recommended statement";
  if (type === "ROLL_CALL") return "Roll call";
  return "Recommended action";
}

/**
 * The robot button that opens a file's AI summary, plus the hairline that
 * separates it from the filename it belongs to.
 *
 * A popover rather than an inline expansion: the summary is a few sentences,
 * and growing every row that has one would undo the scannability the
 * one-line-per-file list exists for. Radix owns the placement, so it flips
 * above/below and clamps to the viewport near the page edges for free, and
 * handles Escape / outside-click / focus return without a hand-rolled
 * listener.
 *
 * Rendered ONLY when there is a stored summary, so a row without one costs
 * nothing — no rail, no reserved width. Anonymous readers never reach this at
 * all: the server mapping (`hideAiForViewer` in queries.ts) nulls `aiSummary`
 * for unauthenticated callers, so the
 * icon simply isn't drawn for them. The one caller that still has the data
 * (a board-capable role that has flipped to "Public view") is gated by
 * `previewingAsPublic` at the call site instead, so what that preview shows
 * matches what an anonymous reader actually gets.
 */
export function AttachmentSummaryButton({
  attachment,
  boardOnly,
  t,
  twoLine,
  variant = "rail",
}: {
  attachment: Attachment;
  boardOnly: boolean;
  t: number;
  /** The row carries a description under the filename, so it's twice as tall. */
  twoLine: boolean;
  /**
   * `rail` (default): an icon-only square behind a hairline, sized to the row.
   * `notes`: the Notes layout's bordered square, as tall as the file's text up
   * to two lines — no hairline, the tile's own border separates it.
   */
  variant?: "rail" | "notes";
}) {
  const accent = boardOnly ? "var(--private)" : "var(--primary-700)";
  // Square at every size — width and height are the one value — and sized to
  // the row it sits in. A filename-with-description row is nearly twice the
  // height of a bare filename, and a button tuned for the short row reads as
  // a stray speck floating in the tall one. Scales with `t` on top of that, so
  // it keeps its proportions through the A−/A+ control.
  const side = (twoLine ? 2.375 : 1.75) * t;
  // The glyph takes most of the square rather than floating in the middle of
  // it: the button's footprint is the hit target, which wants to stay as big
  // as the row allows, but a small icon centred in a large target reads as a
  // mis-sized icon rather than a generous one. 0.65 leaves enough inset for
  // the rounded hover wash to still register as a button.
  const glyph = side * 0.65;
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);

  // Deliberately one line, filename truncating rather than wrapping: the head
  // is a label, and letting a long filename push it to two or three lines
  // makes the summary itself look like the smaller half of the card.
  // The Notes button draws Lucide's summary glyph; the standard rail keeps its robot.
  const HeadIcon = variant === "notes" ? Summary : Bot;
  const head = (
    <div
      className="flex items-center gap-2"
      style={{
        padding: "0.625rem 0.75rem 0.625rem 0.875rem",
        borderBottom: "1px solid var(--border-light)",
        background: boardOnly ? "var(--private-bg-soft)" : "var(--surface-container-low)",
      }}
    >
      <HeadIcon
        className="shrink-0"
        style={{ width: "1.125rem", height: "1.125rem", color: accent }}
        strokeWidth={2}
      />
      <span
        className="uppercase shrink-0"
        style={{ color: accent, fontSize: "0.75rem", fontWeight: 665, letterSpacing: "0.085em" }}
      >
        Generated summary
      </span>
      <span
        className="min-w-0 flex-1 truncate"
        style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}
        title={attachment.fileName}
      >
        {attachment.fileName}
      </span>
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-label="Close summary"
        className="shrink-0 inline-flex items-center justify-center rounded-md transition-colors hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-offset-1"
        style={{
          width: isMobile ? "2.25rem" : "1.625rem",
          height: isMobile ? "2.25rem" : "1.625rem",
          color: "var(--text-muted)",
          outlineColor: accent,
        }}
      >
        <X style={{ width: isMobile ? "1.25rem" : "0.9375rem", height: isMobile ? "1.25rem" : "0.9375rem" }} />
      </button>
    </div>
  );

  const body = (
    <p
      className="whitespace-pre-wrap"
      style={{
        padding: isMobile ? "1rem 1.125rem" : "0.75rem 0.875rem",
        margin: 0,
        color: "var(--text-reading)",
        fontSize: isMobile ? "1rem" : "0.875rem",
        lineHeight: 1.6,
      }}
    >
      {attachment.aiSummary}
    </p>
  );

  const trigger = variant === "notes" ? (
    <AttachmentSummaryTileButton
      boardOnly={boardOnly}
      twoLine={twoLine}
      fileName={attachment.fileName}
      onClick={isMobile ? () => setOpen(true) : undefined}
    />
  ) : (
    <button
      type="button"
      title="Generated summary of this file"
      aria-label={`Generated summary of ${attachment.fileName}`}
      onClick={isMobile ? () => setOpen(true) : undefined}
      className="shrink-0 inline-flex items-center justify-center self-center rounded-md transition-colors hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.94]"
      style={{
        width: `${side}rem`,
        height: `${side}rem`,
        margin: `0 ${0.25 * t}rem`,
        color: accent,
        outlineColor: accent,
      }}
    >
      <Bot
        className="shrink-0"
        style={{ width: `${glyph}rem`, height: `${glyph}rem` }}
        strokeWidth={1.8}
      />
    </button>
  );

  return (
    <>
      {variant === "rail" && <span
        aria-hidden
        className="shrink-0 self-stretch"
        style={{
          width: "1px",
          // Inset top and bottom so the rule reads as a separator between two
          // zones of one row, not as a full-height cell border.
          margin: `${0.375 * t}rem 0`,
          background: boardOnly ? "var(--private-border, rgba(0,0,0,0.09))" : "rgba(0,0,0,0.075)",
        }}
      />}
      {isMobile ? (
        // A popover anchored to a ~40px button is the wrong shape on a phone:
        // it lands as a cramped box with no visible way out, since "click
        // outside" isn't a gesture a touch reader thinks to make. Full screen
        // instead, sliding up from the bottom, with the X doing the work the
        // outside-click does on desktop. Dialog (not a bare fixed div) for the
        // focus trap, Escape handling and body scroll lock.
        <>
          {trigger}
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent
              className="left-0 top-0 h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 flex-col rounded-none data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom-[100%] data-[state=closed]:slide-out-to-bottom-[100%]"
              style={{ display: "flex" }}
            >
              <DialogTitle className="sr-only">
                Generated summary of {attachment.fileName}
              </DialogTitle>
              {head}
              <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-96 max-w-[calc(100vw-1.5rem)] p-0 overflow-hidden"
            style={{ borderColor: "var(--border-light)" }}
          >
            {head}
            {body}
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}

/** Click on a file: our viewer, a new tab for a link, or nothing if DocAccess took it. */
export function openAttachmentFromClick(
  e: MouseEvent,
  attachment: Attachment,
  docAccessUrl: string | null,
  onOpen: (attachment: Attachment) => void,
) {
  if (!attachment.id) return;
  // DocAccess listens on the element itself, so it runs before React's
  // delegated handler. If it took the click, don't open our viewer on
  // top of theirs.
  if (docAccessUrl && e.defaultPrevented) return;
  if (isExternalLink(attachment)) {
    window.open(attachment.url, "_blank", "noopener,noreferrer");
    return;
  }
  onOpen(attachment);
}

/**
 * One row of the item's connected document list. Board-only rows get a wash +
 * lock; the label is sr-only so colour alone never carries the meaning.
 *
 * The row is a flex track of two real buttons rather than one button wrapping
 * the other: opening the file and reading its AI summary are separate actions,
 * and a <button> inside a <button> is invalid HTML that browsers resolve by
 * dropping the inner one (taking its keyboard access with it).
 */
function AttachmentRow({
  attachment,
  isFirst,
  boardOnly,
  t,
  summaryEnabled,
  docAccessUrl,
  onOpen,
}: {
  attachment: Attachment;
  isFirst: boolean;
  boardOnly: boolean;
  t: number;
  /** District has AI attachment summaries switched on, AND not currently previewing as public. */
  summaryEnabled: boolean;
  /**
   * Set when DocAccess may offer its accessible viewer for this file. DocAccess
   * reads `data-docaccess-url` off the element and, once the district has
   * enabled the document in DocAccess, opens its own viewer on click.
   */
  docAccessUrl: string | null;
  onOpen: (attachment: Attachment) => void;
}) {
  const description = hasRealContent(attachment.description) ? attachment.description : null;
  const [hovered, setHovered] = useState(false);
  const showSummary = summaryEnabled && !!attachment.aiSummary?.trim();

  const resting = boardOnly ? "var(--private-bg-soft)" : "transparent";
  const active = boardOnly ? "var(--private-bg)" : "rgba(0,0,0,0.035)";

  return (
    <div
      className="flex items-stretch w-full transition-colors"
      style={{
        background: hovered && attachment.id ? active : resting,
        borderTop: isFirst ? undefined : "1px solid rgba(0,0,0,0.055)",
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        data-docaccess-url={docAccessUrl ?? undefined}
        onClick={(e) => openAttachmentFromClick(e, attachment, docAccessUrl, onOpen)}
        title={attachment.fileName}
        className="min-w-0 flex-1 text-left"
        style={{
          padding: `${0.5625 * t}rem ${0.75 * t}rem`,
          fontSize: `${0.84375 * t}rem`,
          cursor: attachment.id ? "pointer" : "default",
        }}
      >
        {/* Icon shares a flex row with the filename so their midlines match;
            the description (when present) sits under the filename, indented. */}
        <span className="flex items-center gap-2.5 min-w-0">
          <span
            className="shrink-0 inline-flex items-center justify-center"
            style={{ color: boardOnly ? "var(--private)" : "var(--text-muted)" }}
            aria-hidden
          >
            {boardOnly ? (
              <Lock className="w-3.5 h-3.5" strokeWidth={1.8} />
            ) : (
              <FileIcon className="w-3.5 h-3.5" strokeWidth={1.8} />
            )}
          </span>
          <span
            className="min-w-0 flex-1"
            style={{
              color: "var(--text)",
              fontWeight: 535,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {attachment.fileName}
          </span>
        </span>
        {description && (
          <span
            className="block"
            style={{
              marginTop: "0.1875rem",
              // Icon (0.875rem) + gap (0.625rem) so the description lines up
              // under the filename, not under the glyph.
              paddingLeft: "1.5rem",
              color: "var(--text-light)",
              fontWeight: 400,
              fontSize: `${0.8125 * t}rem`,
              lineHeight: 1.4,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {description}
          </span>
        )}
        {boardOnly && <span className="sr-only">Board only</span>}
      </button>
      {showSummary && (
        <AttachmentSummaryButton
          attachment={attachment}
          boardOnly={boardOnly}
          t={t}
          twoLine={!!description}
        />
      )}
    </div>
  );
}

interface AgendaItemViewProps {
  item: AgendaItem;
  index: number;
  /** Layout rhythm scale (TYPE_SCALE). Reading sizes use READING_TYPE rem. */
  t: number;
  role: Role;
  /** The reader may see private content AND has not switched to public preview. */
  showBoardOnly: boolean;
  /** The reader's role can see private content at all (drives the lock styling). */
  canSeePrivate: boolean;
  /** A section motion sits above the list, so even item 0 needs a top rule. */
  firstItemNeedsTopBorder: boolean;
  aiItemSummaryEnabled: boolean;
  /** Drives the per-file robot button on the attachment rows. */
  aiAttachmentSummaryEnabled: boolean;
  /** Mark public PDFs for DocAccess — see src/lib/docaccess.ts. */
  docAccessActive: boolean;
  /** `siblings` is the item's document list, for previous/next in the viewer. */
  onOpenAttachment: (attachment: Attachment, siblings?: Attachment[]) => void;
}

export default function AgendaItemView({
  item,
  index,
  t,
  role,
  showBoardOnly,
  canSeePrivate,
  firstItemNeedsTopBorder,
  aiItemSummaryEnabled: _aiItemSummaryEnabled,
  aiAttachmentSummaryEnabled,
  docAccessActive,
  onOpenAttachment,
}: AgendaItemViewProps) {
  const isMobile = useIsMobile();
  const allAttachments = attachmentsVisibleToRole(item, role).sort((a, b) => {
    if (a.isPrivate === b.isPrivate) return 0;
    return a.isPrivate ? 1 : -1;
  });
  const shownAttachments = showBoardOnly ? allAttachments : allAttachments.filter((a) => !a.isPrivate);

  const boardOnlySummary = item.aiSummary ? item.aiSummary : null;
  const { prefix: itemPrefix, rest: itemTitle } = extractItemPrefix(item.title);
  const showMotion = showBoardOnly && !!item.recommendedAction;

  // True only for a board-capable role that has flipped to "Public view" —
  // canSeePrivate is false for every role that can't toggle preview at all,
  // so this is never true for STAFF/PUBLIC/READER regardless of the algebra.
  // The attachment robot button has no other reason to hide (a real
  // anonymous reader never has attachment.aiSummary in the first place —
  // the server mapping nulls it, see hideAiForViewer), so this is the one gap: without
  // it, a board member previewing "what does the public see" was shown a
  // button the public never gets.
  const previewingAsPublic = canSeePrivate && !showBoardOnly;
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  return (
    <div
      id={`item-${item.id}`}
      data-item-id={item.id}
      className="agenda-item-row grid"
      style={{
        gridTemplateColumns: `${1.75 * t}rem minmax(0, 1fr)`,
        // Equal top/bottom padding so the file list never sits flush against the
        // next item's top border (especially in public view, where board-only
        // blocks are gone and files are last).
        paddingTop: `${1.375 * t}rem`,
        paddingBottom: `${1.375 * t}rem`,
        borderTop:
          index === 0 && !firstItemNeedsTopBorder ? undefined : "1px solid var(--border-light)",
      }}
    >
      {!isMobile && (
        <span
          className="agenda-item-prefix"
          style={{
            color: "var(--text-light)",
            fontSize: readingSize("itemTitle"),
            fontWeight: 645,
            fontVariantNumeric: "tabular-nums",
            letterSpacing: "-0.021em",
            lineHeight: 1.26,
            // Match the motion wrapper's top padding so the letter stays on
            // the same baseline as the title when the navy rule is present.
            paddingTop: showMotion ? `${0.125 * t}rem` : undefined,
          }}
          aria-hidden={!!itemPrefix}
        >
          {itemPrefix}
        </span>
      )}
      <div className="min-w-0">
        {/* Head — the navy rule binds the title to its motion on desktop,
            where its presence alone tells you the item needs a vote. Dropped
            on mobile only, where the indent ate into an already-tight
            column. */}
        <div
          style={
            showMotion && !isMobile
              ? {
                  borderLeft: "2px solid var(--primary-900)",
                  padding: `${0.125 * t}rem 0 ${0.1875 * t}rem ${0.875 * t}rem`,
                }
              : undefined
          }
        >
          <h3
            style={{
              fontFamily: "var(--font-body)",
              color: "var(--text)",
              fontSize: readingSize("itemTitle"),
              fontWeight: 645,
              letterSpacing: "-0.021em",
              lineHeight: 1.26,
            }}
          >
            {/* Mobile only: the item letter rides inline with the title
                rather than taking a line of its own above it — the desktop
                gutter column collapses at that width. Same color as the
                title, so it reads as part of it. */}
            {isMobile && itemPrefix && (
              <span
                aria-hidden
                style={{
                  color: "var(--text)",
                  fontVariantNumeric: "tabular-nums",
                  marginRight: "0.35em",
                }}
              >
                {itemPrefix}
              </span>
            )}
            {itemTitle}
          </h3>
          {showMotion && (
            // The one colored block in the item: an inset tile, same
            // shape and inset as the attachment list below, so the two
            // read as tiles of the same family rather than one card and
            // one full-bleed band.
            <div
              data-tour="meeting-recommended-action"
              style={{
                marginTop: `${0.6875 * t}rem`,
                background: "var(--primary-100)",
                borderRadius: isMobile ? "0.625rem" : "0.5rem",
                padding: `${0.75 * t}rem ${0.875 * t}rem`,
              }}
            >
              <p
                className="uppercase flex items-center gap-1.5"
                style={{
                  color: "var(--primary-900)",
                  fontSize: readingSize("label"),
                  fontFamily: LABEL_FONT,
                  fontWeight: 665,
                  letterSpacing: "0.1em",
                }}
              >
                {recommendedActionLabel(item.recommendedActionType)}
              </p>
              <p
                className="whitespace-pre-wrap"
                style={{
                  color: "var(--text-reading)",
                  fontSize: readingSize("body"),
                  lineHeight: 1.68,
                  margin: `${0.4375 * t}rem 0 0`,
                }}
              >
                {item.recommendedAction}
              </p>
            </div>
          )}
        </div>

        {hasRealContent(item.description) && (
          <div style={{ marginTop: `${0.8125 * t}rem` }}>
            <Expandable
              contentKey={item.description}
              fontSize={readingSize("body")}
              className="agenda-prose leading-relaxed"
            >
              {(p) => <DescriptionView html={item.description} {...p} />}
            </Expandable>
          </div>
        )}

        {/* Board-only prose, labelled by who may read it. The lock plus
            "Private note" is the whole signal a board member needs: this
            paragraph is not on the public agenda. */}
        {showBoardOnly && boardOnlySummary && (
          <div data-tour="meeting-ai-summary" style={{ marginTop: `${1.125 * t}rem` }}>
            <p
              className="uppercase flex items-center gap-1.5"
              style={{
                color: "var(--private)",
                fontSize: readingSize("label"),
                fontFamily: LABEL_FONT,
                fontWeight: 665,
                letterSpacing: "0.1em",
              }}
            >
              <Lock
                className="shrink-0"
                style={{
                  width: readingSize("label"),
                  height: readingSize("label"),
                }}
                strokeWidth={2.4}
              />
              Private note
            </p>
            <div style={{ marginTop: `${0.5 * t}rem` }}>
              <Expandable
                contentKey={boardOnlySummary}
                fontSize={readingSize("body")}
                className="agenda-prose leading-relaxed"
              >
                {(p) => <DescriptionView html={boardOnlySummary} {...p} />}
              </Expandable>
            </div>
          </div>
        )}

        {/* Every document for the item, in one connected list, last. */}
        {shownAttachments.length > 0 && (
          <div
            className="overflow-hidden"
            style={{
              marginTop: `${1.125 * t}rem`,
              background: "var(--surface-container-low)",
              borderRadius: "0.625rem",
            }}
          >
            {shownAttachments.map((att, aIdx) => (
              <Fragment key={att.id ?? aIdx}>
                <AttachmentRow
                  attachment={att}
                  isFirst={aIdx === 0}
                  boardOnly={!!att.isPrivate && canSeePrivate}
                  t={t}
                  summaryEnabled={aiAttachmentSummaryEnabled && !previewingAsPublic}
                  docAccessUrl={docAccessActive ? docAccessUrlFor(att, prefix) : null}
                  onOpen={(a) => onOpenAttachment(a, shownAttachments)}
                />
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
