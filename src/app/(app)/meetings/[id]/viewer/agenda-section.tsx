"use client";

import { Fragment, type Ref } from "react";
import { Lock } from "lucide-react";
import type { Attachment, Role, Section } from "@/lib/types";
import DescriptionView from "@/components/description-view";
import AgendaItemView from "./agenda-item";
import NotesSection from "./notes-section";
import { useIsMobile } from "@/lib/use-is-mobile";
import {
  hasRealContent,
  isBoardRole,
  LABEL_FONT,
  PROSE_MEASURE,
  readingSize,
  sectionShowsMotion,
  visibleSectionItems,
} from "./shared";

interface AgendaSectionProps {
  section: Section;
  /** Layout rhythm scale (TYPE_SCALE). Reading sizes use READING_TYPE rem. */
  t: number;
  role: Role;
  /** The reader's role can see private content at all. */
  canSeePrivate: boolean;
  /** …and they have switched the agenda into public preview. */
  agendaPreviewing: boolean;
  /**
   * Left/right padding, in rem (already multiplied by `t`). Must exceed the
   * closed-session header's tint bleed (`privateBleed`), or that tile runs
   * into the edge of the pane.
   */
  horizontalGutterRem: number;
  /** The district reads in the Notes style (`usesNotesLayout`): render NotesSection instead. */
  notes?: boolean;
  /** Notes only: the item Minutes Mode is minuting, outlined on the agenda. */
  minutesActiveItemId?: string | null;
  /** Notes only: Minutes Mode is minuting the section itself; outline its heading. */
  minutesSectionActive?: boolean;
  aiItemSummaryEnabled: boolean;
  aiAttachmentSummaryEnabled: boolean;
  /** Mark public PDFs for DocAccess — see src/lib/docaccess.ts. */
  docAccessActive: boolean;
  onOpenAttachment: (attachment: Attachment, siblings?: Attachment[]) => void;
  headerRef: Ref<HTMLDivElement>;
}

/** The navy-ruled tile that carries a section's recommended action. */
function SectionMotion({ html, t }: { html: string; t: number }) {
  return (
    <div
      style={{
        borderLeft: "2px solid var(--primary-900)",
        padding: `${0.125 * t}rem 0 ${0.1875 * t}rem ${0.875 * t}rem`,
      }}
    >
      <div
        style={{
          background: "var(--primary-100)",
          borderRadius: "0.5rem",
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
          Section recommended action
        </p>
        <DescriptionView
          html={html}
          className="agenda-prose"
          style={{
            color: "var(--text-reading)",
            fontSize: readingSize("body"),
            lineHeight: "1.68",
            marginTop: `${0.4375 * t}rem`,
          }}
        />
      </div>
    </div>
  );
}

export default function AgendaSection({
  section,
  t,
  role,
  canSeePrivate,
  agendaPreviewing,
  horizontalGutterRem,
  notes = false,
  minutesActiveItemId = null,
  minutesSectionActive = false,
  aiItemSummaryEnabled,
  aiAttachmentSummaryEnabled,
  docAccessActive,
  onOpenAttachment,
  headerRef,
}: AgendaSectionProps) {
  const isMobile = useIsMobile();
  if (notes) {
    return (
      <NotesSection
        section={section}
        role={role}
        canSeePrivate={canSeePrivate}
        agendaPreviewing={agendaPreviewing}
        horizontalGutterRem={horizontalGutterRem}
        aiAttachmentSummaryEnabled={aiAttachmentSummaryEnabled}
        docAccessActive={docAccessActive}
        onOpenAttachment={onOpenAttachment}
        headerRef={headerRef}
        minutesActiveItemId={minutesActiveItemId}
        minutesSectionActive={minutesSectionActive}
      />
    );
  }
  const boardRole = isBoardRole(role);
  const showSectionMotion = sectionShowsMotion(section, role, agendaPreviewing);
  const showSectionDescription =
    hasRealContent(section.description) && (!section.descriptionIsPrivate || boardRole);

  // The first item normally skips a top rule (the section header already has
  // one). The description lives inside the header now, so only a section motion
  // below the divider needs a separate rule above the first item.
  const firstItemNeedsTopBorder = showSectionMotion;

  const items = visibleSectionItems(section, canSeePrivate, agendaPreviewing);

  // The headline is always the real section title — never a derived "requires a
  // vote" line.
  const privateHeader = section.isPrivate && canSeePrivate;
  // Same air above and below the rule under the section title. The value is
  // agenda-item.tsx's paddingTop — that's what sits directly under the rule
  // when the first item has no top border of its own.
  const headerPadBottom = 1.375 * t;
  // How far the closed-session header's tint reaches past the text. Narrower on
  // a phone, where the gutter it has to fit inside is narrower too.
  const privateBleed = (isMobile ? 0.5 : 0.75) * t;
  return (
    <div
      style={{
        // Horizontal padding is the caller's `horizontalGutterRem`, which
        // leaves room for the closed-session header's tint (privateBleed)
        // with air to spare on either side of it. Mobile also matches
        // top and bottom to the same 0.8125rem*t rhythm as the header-to-item
        // gap, instead of two different bespoke values.
        padding: isMobile
          ? `${0.8125 * t}rem ${horizontalGutterRem}rem ${0.8125 * t}rem`
          : // No bottom padding when items end the section: the rule above the
            // pager is the next "item divider", and the last item's own
            // 1.375t of bottom padding is already the air above it — the extra
            // 1.875t that used to sit under it made that gap more than twice
            // the one below the rule (and every other item-to-rule gap).
            `${1.5 * t}rem ${horizontalGutterRem}rem ${items.length > 0 ? 0 : 1.875 * t}rem`,
        // Contain child margins so description/motion gaps can't collapse into
        // the item list and intermittently eat spacing.
        display: "flow-root",
      }}
    >
      {/* Single reading column: title, rules, and items share one right edge.
          rem-based so the title's larger type doesn't inflate the measure the
          way ch would. Left-aligned, not centered: on a wide viewport the
          leftover space beyond the measure sits entirely on the right, so
          the column keeps a fixed left edge against the wrapper's own
          padding rather than drifting to the middle of the pane. */}
      <div style={{ maxWidth: PROSE_MEASURE }}>
          <div
            ref={headerRef}
            // The tour's "Section Items" step anchors here rather than on the
            // whole reading pane: a full-height target leaves no room on any
            // side for the tooltip.
            data-tour="meeting-content"
            style={{
              paddingBottom: `${headerPadBottom}rem`,
              borderBottom: "1px solid var(--border-light)",
              ...(privateHeader
                ? {
                    background: "var(--private-bg)",
                    // The tint reaches privateBleed out past the text so the title
                    // keeps the same left edge as every other section's. It
                    // must stay inside the caller's horizontalGutterRem, or
                    // the tile runs into the edge of the pane.
                    margin: `-${0.5 * t}rem -${privateBleed}rem 0`,
                    // Longhand, not the `padding` shorthand: the shorthand
                    // overwrites paddingBottom in the live DOM style, and
                    // since its value here matches the paddingBottom set
                    // above, React's style diff sees no change and skips
                    // re-applying it when a later render drops this branch —
                    // leaving paddingBottom cleared on every section after
                    // the first private one until a private section sets it
                    // again.
                    paddingTop: `${0.5 * t}rem`,
                    paddingLeft: `${privateBleed}rem`,
                    paddingRight: `${privateBleed}rem`,
                    borderRadius: "0.5rem",
                  }
                : {}),
            }}
          >
            {privateHeader && (
              <div
                className="uppercase inline-flex items-center gap-1.5"
                style={{
                  fontSize: readingSize("label"),
                  fontFamily: LABEL_FONT,
                  fontWeight: 665,
                  letterSpacing: "0.1em",
                  color: "var(--private)",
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
                Board only
              </div>
            )}
            <h2
              style={{
                fontFamily: "var(--font-body)",
                color: "var(--text)",
                fontSize: readingSize("sectionTitle"),
                fontWeight: 670,
                letterSpacing: "-0.032em",
                lineHeight: isMobile ? 1.2 : 1.15,
                marginTop: privateHeader ? `${0.4375 * t}rem` : 0,
                marginBottom: 0,
                ...(isMobile
                  ? {
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical" as const,
                      overflow: "hidden",
                    }
                  : {}),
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
                  fontSize: readingSize("body"),
                  lineHeight: "1.68",
                  marginTop: `${0.75 * t}rem`,
                }}
              />
            )}
          </div>

          {showSectionMotion && (
            <div
              className="agenda-section-motion"
              style={{ paddingTop: `${1.125 * t}rem`, marginLeft: `${1.75 * t}rem` }}
            >
              <SectionMotion html={section.motion ?? ""} t={t} />
            </div>
          )}

          {/* paddingTop (not margin) keeps a stable gap above the first item
              rule — margins were collapsing through this wrapper. */}
          <div
            style={{
              paddingTop: firstItemNeedsTopBorder
                ? `${(isMobile ? 0.75 : 1.125) * t}rem`
                : undefined,
            }}
          >
            {items.length === 0 && (
              // Set like an item's prefix letter (its grey, size, weight and
              // figures), at the column's left edge under the section title.
              // The same paddingTop an item row has, so it sits where the
              // first item would have.
              <p
                style={{
                  margin: 0,
                  paddingTop: `${(isMobile ? 0.75 : 1.375) * t}rem`,
                  color: "var(--text-light)",
                  fontSize: readingSize("itemTitle"),
                  fontWeight: 645,
                  fontVariantNumeric: "tabular-nums",
                  letterSpacing: "-0.021em",
                  lineHeight: 1.26,
                }}
              >
                No agenda items
              </p>
            )}
            {items.map((item, idx) => (
              <Fragment key={item.id}>
                <AgendaItemView
                  item={item}
                  index={idx}
                  t={t}
                  role={role}
                  showBoardOnly={canSeePrivate && !agendaPreviewing}
                  canSeePrivate={canSeePrivate}
                  firstItemNeedsTopBorder={firstItemNeedsTopBorder}
                  aiItemSummaryEnabled={aiItemSummaryEnabled}
                  aiAttachmentSummaryEnabled={aiAttachmentSummaryEnabled}
                  docAccessActive={docAccessActive}
                  onOpenAttachment={onOpenAttachment}
                />
              </Fragment>
            ))}
          </div>
        </div>
      </div>
  );
}
