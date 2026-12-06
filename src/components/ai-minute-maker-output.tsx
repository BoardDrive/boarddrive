"use client";

import { Fragment, useState } from "react";
import { Bot, Check, ChevronRight, CircleX, Copy, FileInput, FileX, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { newsreader } from "@/app/fonts";
import type { ApplyMode } from "@/lib/minutes-apply";
import { lastNameKey } from "@/lib/name-sort";
import { formatClockRange, type SourceWindow } from "@/lib/minutes-source-window";

export interface AiVoteResult {
  votesFor: number;
  votesAgainst: number;
  abstentions: number;
  individualVotes: { memberName: string; vote: string }[];
}

export interface AiMotion {
  text: string;
  movedBy?: string;
  secondedBy?: string;
  voteResult?: AiVoteResult;
}

export interface AiAgendaItem {
  agendaItemId?: string;
  /** Set on segmented runs; a section-level block (a consent motion) has
   *  this and no agendaItemId. */
  sectionId?: string;
  sectionTitle?: string;
  title: string;
  summary: string;
  motions: AiMotion[];
  /**
   * Segmented runs only: the item written three ways. When present the
   * drawer shows all three instead of `summary`, so the secretary — not the
   * model — decides how much each item gets, and can copy from several.
   * `null` means the item had a vote but no discussion — only its motion
   * shows. Items with neither are left out of the list entirely.
   */
  versions?: { topic: string; summary: string; discussion: string } | null;
  /** Segmented runs only: where in the recording this entry was written
   *  from. Drives the drawer's Transcript button. */
  sourceWindow?: SourceWindow;
}

/**
 * Where an AI block sits on the agenda, resolved by the caller from the
 * agenda itself (not the model's wording), so the AI column can draw the same
 * section tiles and item titles the draft does.
 */
export interface AiBlockLabel {
  /** Changes when a new section starts; a tile is drawn at each change. */
  sectionKey: string;
  /** "3" — empty for an unnumbered section. */
  sectionNumber: string;
  sectionName: string;
  /** The agenda item's own title ("A. Approval of Minutes"), shown in place
   *  of the model's; null for a section's own block. */
  itemTitle: string | null;
}

export interface AiMinuteMakerData {
  jobId: string;
  generatedAt: string;
  minutesOutput: { agendaItems: AiAgendaItem[] };
  /** The model that produced this run. Null for runs from before this was tracked. */
  model?: string | null;
  /** Set when the district chose three versions but the run fell back to one
   *  (the alignment failure reason, e.g. "no-timestamps"). */
  segmentedFallback?: string | null;
  /** The stored transcript a segmented run read — what `sourceWindow`s point
   *  into. Null for single-pass runs. */
  transcriptId?: string | null;
}

export const VERSION_ROWS = [
  { key: "topic", label: "Brief" },
  { key: "summary", label: "Summary" },
  { key: "discussion", label: "Full discussion" },
] as const;

export type VersionKey = (typeof VERSION_ROWS)[number]["key"];

/** Replace the item's notes with a version, or add it after what is there. */
export type { ApplyMode };

const SMALL_BUTTON =
  "shrink-0 rounded-md border border-border px-2 py-0.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-warm hover:text-text";

/**
 * Copy / Replace / Add. One fixed width, so the three read as a row of equal
 * buttons and stay put when a label flips to "Copied" / "Replaced" /
 * "Added". Same grey fill, type size and weight as the editor's chrome
 * buttons at the top of the page (editor-chrome.ts, the Form / Cards / Paper
 * toggle), just taller than a text link.
 */
const FLASH_BUTTON =
  "inline-flex h-8 w-[6.75rem] shrink-0 items-center justify-center gap-1.5 rounded-md bg-[rgba(0,0,0,0.06)] px-2 text-sm font-medium text-text transition-colors hover:bg-[rgba(0,0,0,0.11)]";

/** Each action's icon; the icon swaps to a green check for the flash. */
const FLASH_ICONS = { Copy, Replace: FileX, Add: FileInput } as const;

/** Narrative / quote body only — chrome stays on Inter from the page. */
const AI_BODY = newsreader.className;

/**
 * The AI column's section tile — the draft's section band at the drawer's
 * size: the number in a rounded square on the same grey. Sticky, so the
 * section stays named while its blocks scroll under it.
 */
function AiSectionTile({ label }: { label: AiBlockLabel }) {
  return (
    <div className="sticky top-0 z-10 flex items-center gap-2 rounded-lg bg-[var(--surface-container-highest)] p-1 pr-2">
      {label.sectionNumber && (
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary-700 text-xs font-bold text-white">
          {label.sectionNumber}
        </span>
      )}
      <span className="min-w-0 truncate text-[0.8125rem] font-bold text-primary-900">{label.sectionName}</span>
    </div>
  );
}

/** One section in the accordion's list — see `accordion` on the view. */
interface AiAccordionSection {
  /** "section:<id>" — the same key as AiBlockLabel.sectionKey. */
  key: string;
  number: string;
  name: string;
}

function blockCountLabel(n: number): string {
  return n === 0 ? "Nothing recorded" : n === 1 ? "1 item" : `${n} items`;
}

/**
 * An accordion section's title: the section tile as a button. Grey when
 * closed, dark when open — the open one is also sticky, so its name stays
 * in view while its blocks scroll under it.
 */
function AiAccordionTitle({
  sectionKey,
  number,
  name,
  count,
  open,
  onToggle,
}: {
  sectionKey: string;
  number: string;
  name: string;
  count: number;
  open: boolean;
  onToggle: (key: string) => void;
}) {
  return (
    <button
      type="button"
      data-ai-section={sectionKey}
      aria-expanded={open}
      onClick={() => onToggle(sectionKey)}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg p-1 pr-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500",
        open
          ? "sticky top-0 z-10 bg-primary-800 text-white"
          : "bg-[var(--surface-container-highest)] text-primary-900 hover:brightness-95",
      )}
    >
      {number && (
        <span
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-md text-xs font-bold text-white",
            open ? "bg-primary-600" : "bg-primary-700",
          )}
        >
          {number}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-bold">{name}</span>
      <span className={cn("shrink-0 text-xs tabular-nums", open ? "text-white/80" : "text-text-muted")}>
        {blockCountLabel(count)}
      </span>
      <ChevronRight
        aria-hidden
        className={cn("size-4 shrink-0 transition-transform", open ? "rotate-90 text-white/80" : "text-text-muted")}
      />
    </button>
  );
}

/**
 * A small action button that says what it did for a moment afterwards.
 * Stops the click from reaching the block around it, which would otherwise
 * also jump the editor to the item.
 */
function FlashButton({
  label,
  doneLabel,
  onAct,
}: {
  label: string;
  doneLabel: string;
  onAct: () => void | Promise<void>;
}) {
  const [done, setDone] = useState(false);
  const Icon = done ? Check : FLASH_ICONS[label as keyof typeof FLASH_ICONS] ?? Copy;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void Promise.resolve(onAct()).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className={cn(FLASH_BUTTON, done && "text-success")}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={done ? 2.6 : 2} />
      {done ? doneLabel : label}
    </button>
  );
}

function ItemVersionsView({
  versions,
  onApply,
  showActions,
  plain = false,
}: {
  versions: NonNullable<AiAgendaItem["versions"]>;
  /** Absent when there is no item to write into — Copy only. */
  onApply?: (text: string, mode: ApplyMode) => void;
  /** Off for every tile but the active one — see AiMinuteMakerOutputView. */
  showActions: boolean;
  /** Cards: no bordered box around each version — just the labelled text. */
  plain?: boolean;
}) {
  return (
    <div className={plain ? "space-y-4" : "mt-2 space-y-2"}>
      {VERSION_ROWS.map(({ key, label }) =>
        versions[key] ? (
          <div
            key={key}
            className={plain ? "space-y-1.5" : "rounded-md border border-border-light px-3 py-2"}
          >
            <p className="text-xs font-semibold text-primary-900">{label}</p>
            {showActions && (
              <div className={plain ? "flex gap-1" : "mt-1.5 flex gap-1"} data-tour="minutes-ai-actions">
                <FlashButton
                  label="Copy"
                  doneLabel="Copied"
                  onAct={() => navigator.clipboard.writeText(versions[key])}
                />
                {onApply && (
                  <>
                    <FlashButton
                      label="Replace"
                      doneLabel="Replaced"
                      onAct={() => onApply(versions[key], "replace")}
                    />
                    <FlashButton
                      label="Add"
                      doneLabel="Added"
                      onAct={() => onApply(versions[key], "append")}
                    />
                  </>
                )}
              </div>
            )}
            <p
              className={cn(
                AI_BODY,
                plain ? "text-base leading-relaxed text-text" : "mt-1.5 text-base leading-relaxed text-text",
              )}
            >
              {versions[key]}
            </p>
          </div>
        ) : null,
      )}
    </div>
  );
}

/**
 * One row per version: put that version into EVERY item that has one, in a
 * single click. Items with no discussion have no versions and are skipped.
 */
function ApplyAllPanel({ onApplyAll }: { onApplyAll: (key: VersionKey, mode: ApplyMode) => void }) {
  return (
    <div className="rounded-lg border border-border-light bg-surface px-3 py-2.5">
      <p className="mb-2 text-xs font-semibold text-primary-900">Fill every item, in every section</p>
      <div className="space-y-1.5">
        {VERSION_ROWS.map(({ key, label }) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-xs font-medium text-text">{label}</p>
            <div className="flex shrink-0 gap-1">
              <button type="button" onClick={() => onApplyAll(key, "replace")} className={SMALL_BUTTON}>
                Replace all
              </button>
              <button type="button" onClick={() => onApplyAll(key, "append")} className={SMALL_BUTTON}>
                Add all
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function isCarried(v: AiVoteResult): boolean {
  return v.votesFor > v.votesAgainst;
}

function voteToneClass(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (v === "yes" || v === "aye" || v === "yea") return "text-success";
  if (v === "no" || v === "nay") return "text-danger";
  return "text-text-muted";
}

type OrderVotes = (block: AiAgendaItem, votes: AiVoteResult["individualVotes"]) => AiVoteResult["individualVotes"];

/** A motion's votes in calling order when the caller knows it, else by last name. */
function orderedVotes(block: AiAgendaItem, m: AiMotion, orderVotes?: OrderVotes) {
  const recorded = m.voteResult?.individualVotes ?? [];
  return orderVotes
    ? orderVotes(block, recorded)
    : [...recorded].sort((x, y) => lastNameKey(x.memberName).localeCompare(lastNameKey(y.memberName)));
}

/**
 * One motion as the AI heard it: the quote, who moved and seconded, the
 * result and the roll. Copy always; Replace / Append into the entry's Motion
 * field when the caller can write there.
 */
function MotionQuote({
  motion: m,
  votes,
  showActions,
  onApply,
  title,
}: {
  motion: AiMotion;
  votes: AiVoteResult["individualVotes"];
  showActions: boolean;
  onApply?: (text: string, mode: ApplyMode) => void;
  /** Optional heading above the quote (Cards: "AI Generated Motion"). */
  title?: string;
}) {
  return (
    <div className="mt-2">
      {/* Styled like the card's "AI Generated Minutes" column title, so the
          AI's motion reads as the same voice as the AI's narrative above it. */}
      {title && (
        <h3 className="mb-1.5 flex items-center gap-2 font-display text-base font-bold text-primary-900">
          <span
            aria-hidden
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--shad-muted))] text-text-muted"
          >
            <Bot className="size-[1.15rem]" strokeWidth={2.25} />
          </span>
          {title}
        </h3>
      )}
      <div>
        {showActions && (
          <div className="mb-1 flex gap-1">
            <FlashButton label="Copy" doneLabel="Copied" onAct={() => navigator.clipboard.writeText(m.text)} />
            {onApply && (
              <>
                <FlashButton label="Replace" doneLabel="Replaced" onAct={() => onApply(m.text, "replace")} />
                <FlashButton label="Add" doneLabel="Added" onAct={() => onApply(m.text, "append")} />
              </>
            )}
          </div>
        )}
        <p className={cn(AI_BODY, "text-base italic text-text")}>&ldquo;{m.text}&rdquo;</p>
        {(m.movedBy || m.secondedBy) && (
          <p className="mt-0.5 text-xs text-text-muted">
            {m.movedBy && <>Moved by {m.movedBy}</>}
            {m.movedBy && m.secondedBy && " · "}
            {m.secondedBy && <>Seconded by {m.secondedBy}</>}
          </p>
        )}
        {m.voteResult && (
          <p
            className={cn(
              "mt-0.5 text-xs font-semibold",
              isCarried(m.voteResult) ? "text-success" : "text-danger",
            )}
          >
            {isCarried(m.voteResult) ? "Passed" : "Failed"}{" "}
            {m.voteResult.votesFor}–{m.voteResult.votesAgainst}–{m.voteResult.abstentions}
          </p>
        )}
        {votes.length > 0 && (
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs leading-relaxed text-text-muted marker:text-text-light">
            {votes.map((v, k) => (
              <li key={k}>
                {v.memberName}{" "}
                <span className={cn("font-semibold uppercase", voteToneClass(v.vote))}>{v.vote}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * The AI minutes for ONE agenda entry — what the Cards editor shows inside
 * each card. `blocks` is the entry's own block, if the run has one, followed
 * by any blocks that matched no agenda item but fell in this section (a
 * section card only). Every version and every motion quote carries Copy,
 * Replace and Append; the card already names the entry, so the entry's own
 * block shows no title. Plain content — no nested bordered tiles.
 */
export function AiEntryPanel({
  blocks,
  kind,
  onApplyNotes,
  onApplyMotion,
  orderVotes,
  onOpenTranscript,
  listeningTo,
}: {
  blocks: { block: AiAgendaItem; offAgenda: boolean }[];
  kind: "item" | "section";
  /** Open the transcript for a block's window. Absent (no stored transcript,
   *  or a viewer who may not read one): no Transcript button. */
  onOpenTranscript?: (block: AiAgendaItem & { sourceWindow: SourceWindow }) => void;
  /** The window the shelf's player is on, if any — that entry reads "Playing". */
  listeningTo?: SourceWindow | null;
  /** Write into this entry's notes. Absent: Copy only. */
  onApplyNotes?: (text: string, mode: ApplyMode) => void;
  /** Write into this entry's Motion field. Absent: Copy only. */
  onApplyMotion?: (text: string, mode: ApplyMode) => void;
  orderVotes?: OrderVotes;
}) {
  if (blocks.length === 0) {
    return (
      <div className="flex items-center gap-3">
        <span className="inline-flex h-12 shrink-0 items-center py-1.5 text-text-muted">
          <CircleX className="h-full w-auto" strokeWidth={1.5} aria-hidden />
        </span>
        <p className="min-w-0 text-base text-text-muted">
          The AI minutes have no text for this {kind}.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-5">
      {blocks.map(({ block: a, offAgenda }, i) => (
        <div key={i} className="space-y-3">
          {offAgenda && (
            <h4 className="flex items-baseline gap-2 text-sm font-semibold text-primary-900">
              <span className="shrink-0 rounded-md bg-surface-warm px-1.5 text-[0.6875rem] font-semibold text-text-muted">
                Not on agenda
              </span>
              <span className="min-w-0">{a.title}</span>
            </h4>
          )}
          {onOpenTranscript && a.sourceWindow && (() => {
            const w = a.sourceWindow;
            const playing =
              !!listeningTo && listeningTo.startMs === w.startMs && listeningTo.endMs === w.endMs;
            return (
              <button
                type="button"
                onClick={() => onOpenTranscript({ ...a, sourceWindow: w })}
                aria-label={`${playing ? "Playing" : "Listen to"} the meeting from ${formatClockRange(w)}`}
                title={playing ? "Playing below. Press to start this part again." : "Play the part of the meeting this was written from"}
                className={cn(
                  "inline-flex h-8 items-center gap-2 rounded-full px-3 text-xs font-semibold transition-colors",
                  playing
                    ? "border border-primary-900 bg-primary-100 text-primary-900"
                    : "bg-primary-900 text-white hover:bg-primary-800"
                )}
              >
                <Play className="size-3" fill="currentColor" aria-hidden />
                {playing ? "Playing" : "Listen"}
                <span className="font-normal opacity-80">
                  {formatClockRange(w)}
                  {w.precision !== "own" && " · approx."}
                </span>
              </button>
            );
          })()}
          {a.versions !== undefined ? (
            a.versions ? (
              <ItemVersionsView versions={a.versions} showActions plain onApply={onApplyNotes} />
            ) : (
              <p className="text-base text-text-muted">No discussion recorded, only the motion.</p>
            )
          ) : (
            a.summary && (
              <div className="space-y-1.5">
                <div className="flex gap-1" data-tour="minutes-ai-actions">
                  <FlashButton label="Copy" doneLabel="Copied" onAct={() => navigator.clipboard.writeText(a.summary)} />
                  {onApplyNotes && (
                    <>
                      <FlashButton label="Replace" doneLabel="Replaced" onAct={() => onApplyNotes(a.summary, "replace")} />
                      <FlashButton label="Add" doneLabel="Added" onAct={() => onApplyNotes(a.summary, "append")} />
                    </>
                  )}
                </div>
                <p className={cn(AI_BODY, "text-base leading-relaxed text-text")}>{a.summary}</p>
              </div>
            )
          )}
          {a.motions.map((m, j) => (
            <MotionQuote
              key={j}
              motion={m}
              votes={orderedVotes(a, m, orderVotes)}
              showActions
              title="AI Generated Motion"
              onApply={onApplyMotion}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

const TOUR_SAMPLE_BLOCK: AiAgendaItem = {
  title: "Example item",
  summary: "",
  versions: {
    topic: "Minutes of the prior meeting approved as presented.",
    summary:
      "The board reviewed the minutes of the prior meeting. No corrections were requested, and the minutes were approved as presented.",
    discussion:
      "The president asked whether there were any corrections to the minutes of the prior meeting. Hearing none, a motion was made to approve them as presented. The motion was seconded and carried unanimously.",
  },
  motions: [
    {
      text: "Move to approve the minutes as presented.",
      movedBy: "Board Member Alvarez",
      secondedBy: "Board Member Chen",
      voteResult: {
        votesFor: 3,
        votesAgainst: 0,
        abstentions: 0,
        individualVotes: [
          { memberName: "Board Member Alvarez", vote: "Yes" },
          { memberName: "Board Member Chen", vote: "Yes" },
          { memberName: "Board Member Okafor", vote: "Yes" },
        ],
      },
    },
  ],
};

/**
 * Stand-in for the AI Minute Maker's output, shown by the Draft Minutes tour
 * while a meeting has none, so a first-time user can see what Copy / Replace /
 * Append sit beside. Nothing here writes anywhere: Replace and Append are
 * handed no-ops, and the tour takes it away when it moves on.
 */
export function AiTourSample() {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-md bg-surface-warm px-2.5 py-1.5">
        <span className="shrink-0 rounded-md bg-primary-700 px-1.5 text-[0.6875rem] font-semibold uppercase tracking-wide text-white">
          Example
        </span>
        <span className="text-xs text-text-muted">
          Sample text. Your own AI minutes appear here once you generate them.
        </span>
      </div>
      <AiEntryPanel
        blocks={[{ block: TOUR_SAMPLE_BLOCK, offAgenda: false }]}
        kind="item"
        onApplyNotes={() => {}}
        onApplyMotion={() => {}}
      />
    </div>
  );
}

export function AiMinuteMakerOutputView({
  data,
  highlightIdx = null,
  onItemClick,
  onApply,
  onApplyAll,
  onApplyMotion,
  orderVotes,
  labels,
  accordion,
  className,
}: {
  data: AiMinuteMakerData;
  highlightIdx?: number | null;
  onItemClick?: (idx: number) => void;
  /** Write one version into one item's notes. Adds Replace / Append beside
   *  Copy on every version of an agenda item. */
  onApply?: (agendaItemId: string, text: string, mode: ApplyMode) => void;
  /** Write one version into every item at once — the panel at the top. */
  onApplyAll?: (key: VersionKey, mode: ApplyMode) => void;
  /**
   * Put a motion's words, as the AI heard them, into the Motion field of the
   * entry this block belongs to — an agenda item, or a section's own motion.
   * Adds Replace and Append beside Copy on each motion quote. Absent: Copy only.
   */
  onApplyMotion?: (target: { agendaItemId?: string; sectionId?: string }, text: string, mode: ApplyMode) => void;
  /** Order a motion's votes the way they were called (the motion tracker's
   *  rotation). Without it, votes read alphabetically by last name. */
  orderVotes?: OrderVotes;
  /**
   * Agenda placement per block index. When given, blocks are grouped under
   * compact section tiles (frozen at the top of the scroller while their
   * section is in view) and titled with the agenda item's own title.
   * A block with no entry matched no agenda item and is marked as such.
   */
  labels?: Map<number, AiBlockLabel>;
  /**
   * With `labels`: show every section as a title, only `openKey`'s blocks
   * visible. The caller decides which one is open (the drawer follows the
   * sheet) and hears clicks on the titles. Blocks matching no agenda item
   * stay in the section they fall in.
   */
  accordion?: {
    sections: AiAccordionSection[];
    openKey: string | null;
    onToggle: (key: string) => void;
  };
  className?: string;
}) {
  const interactive = !!onItemClick;
  const hasVersions = data.minutesOutput.agendaItems.some((a) => a.versions);
  // Block indexes where a new section starts, so a tile is drawn only there.
  // Blocks matching no agenda item stay under the running section.
  const sectionStarts = new Set<number>();
  if (labels) {
    let current: string | null = null;
    data.minutesOutput.agendaItems.forEach((_, i) => {
      const key = labels.get(i)?.sectionKey;
      if (key && key !== current) {
        sectionStarts.add(i);
        current = key;
      }
    });
  }

  const renderEntry = (a: AiAgendaItem, i: number) => {
    const label = labels?.get(i) ?? null;
    const band = label && sectionStarts.has(i) && !accordion ? <AiSectionTile label={label} /> : null;
    const block = (
      <>
        {labels ? (
          <h4 className="flex items-baseline gap-2 text-sm font-semibold text-primary-900">
            {!label && (
              <span className="shrink-0 rounded-md bg-surface-warm px-1.5 text-[0.6875rem] font-semibold text-text-muted">
                Not on agenda
              </span>
            )}
            <span className="min-w-0">{label?.itemTitle ?? a.title}</span>
          </h4>
        ) : (
          <h4 className="text-sm font-semibold text-primary-900">{a.title}</h4>
        )}
        {/* `versions: null` is an item with a vote but no discussion:
            just its motion, below, with no note saying so. Items with
            neither are not in the list at all. */}
        {a.versions !== undefined ? (
          a.versions && (
            <ItemVersionsView
              versions={a.versions}
              // In the drawer, Copy / Replace / Append appear only on the
              // ACTIVE tile — the one matching the item the sheet is on.
              // Clicking any other tile first makes it active, which moves
              // the sheet to that item, so the secretary always sees
              // which item a version is about to land in before the
              // buttons exist to put it there.
              showActions={!interactive || highlightIdx === i}
              onApply={
                onApply && a.agendaItemId
                  ? (text, mode) => onApply(a.agendaItemId as string, text, mode)
                  : undefined
              }
            />
          )
        ) : (
          a.summary && <p className={cn(AI_BODY, "mt-1 text-base leading-relaxed text-text")}>{a.summary}</p>
        )}
        {a.motions.map((m, j) => (
          <MotionQuote
            key={j}
            motion={m}
            votes={orderedVotes(a, m, orderVotes)}
            showActions={!interactive || highlightIdx === i}
            onApply={
              onApplyMotion && (a.agendaItemId || a.sectionId)
                ? (text, mode) =>
                    onApplyMotion(
                      a.agendaItemId ? { agendaItemId: a.agendaItemId } : { sectionId: a.sectionId },
                      text,
                      mode,
                    )
                : undefined
            }
          />
        ))}
      </>
    );

    if (!interactive) {
      return (
        <Fragment key={i}>
          {band}
          <div className="rounded-lg border border-border-light bg-surface px-4 py-3">
            {block}
          </div>
        </Fragment>
      );
    }

    return (
      <Fragment key={i}>
      {band}
      <div
        data-ai-block={i}
        role="button"
        tabIndex={0}
        aria-label={`Scroll the editor to “${a.title}”`}
        onClick={(e) => {
          // Selecting text to copy must not also jump the editor.
          const sel = window.getSelection();
          if (
            sel &&
            !sel.isCollapsed &&
            e.currentTarget.contains(sel.anchorNode)
          ) {
            return;
          }
          onItemClick(i);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onItemClick(i);
          }
        }}
        title={
          highlightIdx === i
            ? "Select text to copy"
            : "Jump to this item in the editor"
        }
        className={cn(
          "rounded-lg px-2 py-1.5 transition-colors duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500",
          // Under frozen section tiles a block scrolled "to the top" must
          // land below the tile, not behind it; the drawer reads this.
          // ml-6 indents it past the tile's number square.
          labels ? "ml-6 -mr-2 scroll-mt-16" : "-mx-2 scroll-mt-2",
          // Light blue when active: the "current item" colour in both
          // columns (section tiles are grey). No hover wash — click only.
          highlightIdx === i
            ? "cursor-text bg-primary-100"
            : "cursor-pointer",
        )}
      >
        {block}
      </div>
      </Fragment>
    );
  };

  const applyAll = onApplyAll && hasVersions && <ApplyAllPanel onApplyAll={onApplyAll} />;

  if (accordion && labels) {
    // Blocks per section, in document order. A block matching no agenda item
    // joins the section it falls in; one before any section gets its own
    // "Not on agenda" group at the end.
    const groups = new Map<string, number[]>();
    const extra: AiAccordionSection[] = [];
    const known = new Set(accordion.sections.map((s) => s.key));
    let running: string | null = null;
    data.minutesOutput.agendaItems.forEach((_, i) => {
      const label = labels.get(i);
      if (label) running = label.sectionKey;
      const key = running ?? "unplaced";
      if (!groups.has(key)) {
        groups.set(key, []);
        if (!known.has(key)) {
          extra.push(
            label
              ? { key, number: label.sectionNumber, name: label.sectionName }
              : { key, number: "", name: "Not on agenda" },
          );
        }
      }
      groups.get(key)!.push(i);
    });

    return (
      <div className={cn("space-y-1.5", className)}>
        {applyAll && <div className="pb-3">{applyAll}</div>}
        {[...accordion.sections, ...extra].map((s) => {
          const idxs = groups.get(s.key) ?? [];
          const open = accordion.openKey === s.key;
          return (
            <div key={s.key}>
              <AiAccordionTitle
                sectionKey={s.key}
                number={s.number}
                name={s.name}
                count={idxs.length}
                open={open}
                onToggle={accordion.onToggle}
              />
              {open && (
                <div className="space-y-3 pt-2 pb-3">
                  {idxs.length === 0 ? (
                    <p className="ml-8 text-base italic text-text-muted">Nothing recorded for this section.</p>
                  ) : (
                    idxs.map((i) => renderEntry(data.minutesOutput.agendaItems[i], i))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className={cn("space-y-5", className)}>
      {applyAll}
      {data.minutesOutput.agendaItems.map(renderEntry)}
    </div>
  );
}
