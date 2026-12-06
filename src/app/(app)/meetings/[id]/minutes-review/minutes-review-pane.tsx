"use client";

/**
 * The AI Review drawer's body — findings from checking the draft minutes
 * against the AI Minutes record, or for spelling and grammar alone when the
 * meeting has no AI Minutes.
 *
 * Deliberately not `quality-review-panel.tsx`. That component is the agenda
 * review's whole slide-out: it owns its own dock registration, its slide
 * animation, the edge-tab host, and an app-level task context that exists so a
 * run survives navigating into an item editor. None of that applies here — the
 * shell, the tabs and the dock belong to `minutes-drawers.tsx`, which already
 * carries two other panes. So this is only the body, and what it shares with
 * the agenda panel is the *shape* of a findings list: severity buckets, a Seen
 * tab, a row per finding, a re-run in the footer.
 *
 * What is different is the row. A finding here is a disagreement between two
 * documents, so the row shows both sides — what the draft says and what the AI
 * record says — rather than one description of a problem. Without that the
 * secretary has to take the model's word for it, and on a factual claim about
 * their own meeting that is exactly the wrong thing to ask.
 */

import { useEffect, useMemo, useState } from "react";
import { Check, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import HopLoader from "@/components/hop-loader";
import {
  isMinutesWritingFinding,
  minutesAckKey,
  type MinutesFinding,
  type MinutesFindingCategory,
  type MinutesFindingSeverity,
} from "@/lib/minutes-review-types";
import type { MinutesReviewState } from "./use-minutes-review";

const SEVERITY_LABEL: Record<MinutesFindingSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  suggestion: "Check",
};

const SEVERITY_BADGE: Record<MinutesFindingSeverity, "danger" | "warning" | "info"> = {
  critical: "danger",
  warning: "warning",
  suggestion: "info",
};

/** What each category is, in the secretary's words rather than the schema's. */
const CATEGORY_LABEL: Record<MinutesFindingCategory, string> = {
  fact: "Fact",
  vote: "Vote",
  motion: "Motion",
  attribution: "Who",
  time: "Time",
  omission: "Missing",
  unsupported: "Unsupported",
  spelling: "Spelling",
  grammar: "Grammar",
};

/**
 * Buckets, and why there are five rather than four.
 *
 * The first three are the facts pass's severities. `writing` is its own
 * bucket rather than a fourth severity because a typo and a wrong vote tally
 * are not two points on one scale — one is a falsified board record and the
 * other is a typo. Ranking them together makes the factual list less
 * credible, and a secretary who learns the list is mostly typos stops reading
 * the part that matters.
 */
type TabKey = MinutesFindingSeverity | "writing" | "acknowledged";

const TAB_LABEL: Record<TabKey, string> = {
  ...SEVERITY_LABEL,
  writing: "Writing",
  acknowledged: "Seen",
};

const TAB_ACTIVE: Record<TabKey, string> = {
  critical: "border-danger bg-danger-bg text-danger",
  warning: "border-warning bg-warning-bg text-warning",
  suggestion: "border-info bg-info-bg text-info",
  writing: "border-success bg-success-bg text-success",
  acknowledged: "border-text-light bg-surface-warm text-text-secondary",
};

const TAB_ORDER: TabKey[] = [
  "critical",
  "warning",
  "suggestion",
  "writing",
  "acknowledged",
];

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

/** The `data-paper-entity` / outline key a finding's scope points at. */
function entityKeyFor(finding: MinutesFinding): string | null {
  if (finding.scope.itemId) return `item:${finding.scope.itemId}`;
  if (finding.scope.sectionId) return `section:${finding.scope.sectionId}`;
  return null;
}

export default function MinutesReviewPane({
  review,
  onJump,
  hasAiMinutes,
  onOpenAiMinutes,
}: {
  review: MinutesReviewState;
  /** Bring the sheet up to the entry a finding is about. */
  onJump: (entityKey: string) => void;
  /** Whether the meeting has AI Minutes. Without them a run checks writing only. */
  hasAiMinutes: boolean;
  /** Opens the AI Minutes drawer, where this page offers one. */
  onOpenAiMinutes?: () => void;
}) {
  const { data, loading, generating, streamedCount, error, run } = review;
  // What a stored review covers is a fact about that run, not about the meeting
  // now: AI Minutes generated afterwards do not retroactively check it.
  const writingOnly = data?.content.writingOnly === true;
  const [activeTab, setActiveTab] = useState<TabKey>("critical");
  // Why a Seen / Restore was refused, by finding. Printed on that finding's own
  // row: the pane-level error sits at the top of a scroll area the reader may
  // have scrolled away from.
  const [ackErrors, setAckErrors] = useState<Record<string, string>>({});
  const acknowledge = async (f: MinutesFinding, acknowledged: boolean) => {
    const key = minutesAckKey(f);
    setAckErrors((prev) => {
      if (!(key in prev)) return prev;
      const rest = { ...prev };
      delete rest[key];
      return rest;
    });
    const failure = await review.toggleAck(f, acknowledged);
    if (failure) setAckErrors((prev) => ({ ...prev, [key]: failure }));
  };

  const ackedKeys = useMemo(
    () => new Set((data?.acks ?? []).map((a) => a.key)),
    [data],
  );

  // An acknowledged finding leaves its severity bucket for the fourth tab; the
  // ack key re-matches it when a later run re-finds the same disagreement.
  const grouped = useMemo(() => {
    const groups: Record<TabKey, MinutesFinding[]> = {
      critical: [],
      warning: [],
      suggestion: [],
      writing: [],
      acknowledged: [],
    };
    if (!data) return groups;
    for (const f of data.content.findings) {
      if (ackedKeys.has(minutesAckKey(f))) groups.acknowledged.push(f);
      else if (isMinutesWritingFinding(f)) groups.writing.push(f);
      else groups[f.severity].push(f);
    }
    return groups;
  }, [data, ackedKeys]);

  const counts = useMemo(
    () => ({
      critical: grouped.critical.length,
      warning: grouped.warning.length,
      suggestion: grouped.suggestion.length,
      writing: grouped.writing.length,
      acknowledged: grouped.acknowledged.length,
      total: TAB_ORDER.reduce((n, tab) => n + grouped[tab].length, 0),
    }),
    [grouped],
  );

  // Keep the active tab pointed at a non-empty bucket.
  useEffect(() => {
    if (counts.total === 0) return;
    if (counts[activeTab] === 0) {
      const firstNonEmpty = TAB_ORDER.find((t) => counts[t] > 0);
      if (firstNonEmpty) setActiveTab(firstNonEmpty);
    }
  }, [counts, activeTab]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {error && (
          <div className="rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger">{error}</div>
        )}

        {/* Same split as the agenda shelf (src/components/quality-review-panel
            .tsx), and for the same reasons: the hop while there is nothing to
            read, the compact spinner once findings are streaming, and the
            spinner for the brief fetch of a stored review. */}
        {generating && !data && (
          <div className="py-1">
            <HopLoader
              caption="Checking the draft"
              sub="You can keep writing while this runs — it reads the draft as it was when you started."
            />
          </div>
        )}

        {loading && !generating && !data && (
          <div className="flex items-start gap-3 py-1">
            <div className="mt-0.5 size-4 shrink-0 animate-spin rounded-full border-2 border-border-light border-t-primary-700" />
            <div className="min-w-0 text-sm text-text-muted">
              <p>Loading the last review…</p>
            </div>
          </div>
        )}

        {!data && !loading && !generating && !error && (
          <div className="flex flex-col items-start gap-3 pt-1">
            {hasAiMinutes ? (
              <>
                <p className="text-sm leading-relaxed text-text-muted">
                  Check your draft against the AI Minutes for this meeting. It looks for
                  places the draft may have the facts wrong — a vote tally, a motion&apos;s
                  terms, who moved or seconded, an action that is missing — and treats the
                  AI record as the more likely account of what happened.
                </p>
                <p className="text-sm leading-relaxed text-text-muted">
                  It also catches spelling and grammar mistakes. Wording and style are yours.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm leading-relaxed text-text-muted">
                  Check your draft for spelling and grammar mistakes. It never sees your
                  motions, votes or members&apos; names, so it cannot suggest a change to
                  the record itself.
                </p>
                <p className="text-sm leading-relaxed text-text-muted">
                  There are no AI Minutes for this meeting, so votes, motions and who
                  moved or seconded are not checked. Generate AI Minutes to include those.
                </p>
                {onOpenAiMinutes && (
                  <button
                    type="button"
                    onClick={onOpenAiMinutes}
                    className="rounded-lg bg-primary-100 px-3.5 py-2 text-sm font-semibold text-primary-900 transition-opacity hover:opacity-90"
                  >
                    Open AI Minutes
                  </button>
                )}
              </>
            )}
            <Button size="sm" onClick={run}>
              {hasAiMinutes ? "Run AI Quality Review" : "Check spelling and grammar"}
            </Button>
          </div>
        )}

        {data && (
          <>
            {generating && (
              <div className="flex items-start gap-2 text-sm text-text-muted">
                <div className="mt-0.5 size-3.5 shrink-0 animate-spin rounded-full border-2 border-border-light border-t-primary-700" />
                <div className="min-w-0">
                  <p>
                    {streamedCount === 0
                      ? "Checking the draft…"
                      : `Checking the draft — ${streamedCount} finding${streamedCount === 1 ? "" : "s"} so far`}
                  </p>
                </div>
              </div>
            )}

            {/* Summary — written last, so it stays hidden until the run lands. */}
            {!generating && (
              <div className="rounded-lg bg-surface p-3">
                <div className="mb-1 text-xs font-semibold uppercase tracking-[0.06em] text-text-muted">
                  Summary
                </div>
                <p className="text-sm leading-relaxed text-text">
                  {data.content.summary || "—"}
                </p>
              </div>
            )}

            {!generating && writingOnly && (
              <div className="rounded-lg bg-surface-warm px-3 py-2 text-sm text-text-muted">
                {hasAiMinutes
                  ? "This review checked spelling and grammar only. AI Minutes exist now, so re-run it to check votes, motions and names too."
                  : "Spelling and grammar only. Votes, motions and names were not checked because this meeting has no AI Minutes."}
              </div>
            )}

            {counts.total === 0 && generating ? null : counts.total === 0 ? (
              <div className="rounded-lg border-l-4 border-success bg-success-bg px-4 py-3 text-sm font-medium text-success">
                {writingOnly
                  ? "No spelling or grammar problems found."
                  : "Nothing flagged. The draft matches the AI Minutes."}
              </div>
            ) : (
              <>
                {!generating && (
                  <p className="text-sm text-text-muted">
                    Click a finding to bring the page to that entry.
                  </p>
                )}

                <div className="grid grid-cols-5 gap-1.5">
                  {TAB_ORDER.map((tab) => {
                    const active = activeTab === tab;
                    const n = counts[tab];
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setActiveTab(tab)}
                        disabled={n === 0}
                        className={cn(
                          "cursor-pointer rounded-lg border p-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? TAB_ACTIVE[tab]
                            : "border-border bg-surface text-text hover:bg-surface-warm",
                        )}
                      >
                        <div className="truncate text-[0.6875rem] font-semibold">
                          {TAB_LABEL[tab]}
                        </div>
                        <div className="mt-0.5 text-lg font-bold leading-none">{n}</div>
                      </button>
                    );
                  })}
                </div>

                {grouped[activeTab].length === 0 ? (
                  <p className="text-sm text-text-muted">
                    No {TAB_LABEL[activeTab].toLowerCase()} findings.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {grouped[activeTab].map((f) => (
                      <MinutesFindingRow
                        key={f.id}
                        finding={f}
                        acked={activeTab === "acknowledged"}
                        onToggleAck={(acknowledged) => void acknowledge(f, acknowledged)}
                        error={ackErrors[minutesAckKey(f)] ?? null}
                        onJump={onJump}
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>

      {data && (
        <div className="flex items-center justify-between gap-2 border-t border-border-light px-5 py-3">
          {/* Two lines, not one truncated one. `truncate` is
              white-space:nowrap plus an ellipsis, so the model — an id, and on
              the minutes review two of them joined with a plus — was cut off
              mid-word every time. The timestamp and the model are two
              different facts anyway: when the review ran, then what ran it.
              `break-words` covers an id with no spaces in it, and the model
              sits a shade lighter so the line worth scanning stays first.
              The other review's footer is laid out the same way. */}
          <span className="min-w-0 text-xs leading-snug text-text-muted">
            {!generating && data.generatedAt && (
              <>
                <span className="block">
                  Last checked {formatTimestamp(data.generatedAt)}
                </span>
                {data.model && (
                  <span className="block break-words text-text-light">
                    {data.model}
                  </span>
                )}
              </>
            )}
          </span>
          <Button loading={generating} variant="outline" size="sm" onClick={run} >
            {generating ? "Checking…" : "Re-check"}
          </Button>
        </div>
      )}
    </div>
  );
}

function MinutesFindingRow({
  finding,
  acked,
  onToggleAck,
  error,
  onJump,
}: {
  finding: MinutesFinding;
  acked: boolean;
  onToggleAck: (acknowledged: boolean) => void;
  /** The reason the last Seen / Restore on this finding was refused. */
  error: string | null;
  onJump: (entityKey: string) => void;
}) {
  const entityKey = entityKeyFor(finding);
  const jump = () => {
    if (entityKey) onJump(entityKey);
  };

  return (
    <li
      className={cn(
        "rounded-lg border border-border-light bg-surface px-3 py-2.5",
        entityKey && "cursor-pointer transition-colors hover:bg-surface-warm",
      )}
      onClick={entityKey ? jump : undefined}
      onKeyDown={
        entityKey
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                jump();
              }
            }
          : undefined
      }
      role={entityKey ? "button" : undefined}
      tabIndex={entityKey ? 0 : undefined}
    >
      <div className="flex min-w-0 items-start gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 text-sm font-semibold",
            entityKey ? "text-primary-700" : "text-text",
          )}
        >
          {finding.title}
        </span>
        <span className="shrink-0 rounded-md bg-surface-warm px-1.5 py-0.5 text-[0.6875rem] font-semibold uppercase tracking-[0.04em] text-text-muted">
          {CATEGORY_LABEL[finding.category]}
        </span>
      </div>
      {acked && (
        <div className="mt-1">
          <Badge variant={SEVERITY_BADGE[finding.severity]}>
            {SEVERITY_LABEL[finding.severity]}
          </Badge>
        </div>
      )}
      <p className="mt-1 text-sm leading-relaxed text-text">{finding.detail}</p>

      {/* Both sides of the disagreement, in the order they are weighed: what
          the draft says, then the record it is being checked against. */}
      {(finding.draftQuote || finding.aiQuote) && (
        <div className="mt-2 space-y-1.5">
          {finding.draftQuote && (
            <QuoteLine label="Your draft" text={finding.draftQuote} tone="draft" />
          )}
          {finding.aiQuote && (
            <QuoteLine label="AI Minutes" text={finding.aiQuote} tone="ai" />
          )}
        </div>
      )}

      {finding.suggestedFix && (
        <p className="mt-2 text-xs leading-relaxed text-text-muted">
          <span className="font-semibold">Suggested fix: </span>
          {finding.suggestedFix}
        </p>
      )}

      <div className="mt-2.5">
        <Button
          type="button"
          size="sm"
          variant={acked ? "outline" : "default"}
          title={acked ? "Restore" : "Seen."}
          aria-label={acked ? "Restore finding" : "Mark finding as seen"}
          className="h-auto min-w-[5.5rem] rounded-lg px-4 py-2.5 text-[0.8125rem] font-medium"
          onClick={(e) => {
            e.stopPropagation();
            onToggleAck(!acked);
          }}
        >
          {acked ? (
            <>
              <Undo2 className="size-3.5" strokeWidth={2.5} />
              Restore
            </>
          ) : (
            <>
              <Check className="size-3.5" strokeWidth={2.5} />
              Seen
            </>
          )}
        </Button>
        {error && (
          <p
            role="alert"
            className="mt-2 rounded-md px-2.5 py-1.5 text-xs"
            style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
          >
            {acked ? "Not restored" : "Not marked as seen"}, so it is back where it was. {error}
          </p>
        )}
      </div>
    </li>
  );
}

function QuoteLine({
  label,
  text,
  tone,
}: {
  label: string;
  text: string;
  tone: "draft" | "ai";
}) {
  return (
    <div
      className={cn(
        "border-l-2 pl-2.5",
        tone === "draft" ? "border-warning" : "border-border-light",
      )}
    >
      <div className="text-[0.6875rem] font-semibold uppercase tracking-[0.04em] text-text-light">
        {label}
      </div>
      <p className="text-xs leading-relaxed text-text-muted">&ldquo;{text}&rdquo;</p>
    </div>
  );
}
