"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  MinusCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import DescriptionEditor from "@/components/description-editor";
import EditorHeader from "@/components/editor-header";
import MeetingDateTile from "@/components/meeting-date-tile";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { splitTitle } from "@/lib/agenda-titles";
import type { RecommendedActionType } from "@/lib/types";
import { recommendForSummary, recommendationReason } from "@/lib/summary-recommendation";

/** Whether a TipTap HTML value (or plain text) has any real content in it. */
const hasText = (value: string) =>
  value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().length > 0;

export interface SummaryMakerItem {
  id: string;
  sectionId: string;
  letter: string;
  title: string;
  isPrivate: boolean;
  recommendedActionType: RecommendedActionType;
  attachmentCount: number;
  /** Words in the public description and in the Private note. Counts only: the
   *  recommendation rule needs them, and the note's text stays on the server. */
  descriptionWords: number;
  privateNoteWords: number;
  /** The AI-generated board summary (agenda_items.item_summary) — NOT the
   *  hand-typed Private note, which this page never reads or writes. */
  itemSummary: string;
  itemSummaryAt: string | null;
}

export interface SummaryMakerSection {
  id: string;
  title: string;
  isPrivate: boolean;
  items: SummaryMakerItem[];
}

interface SummaryMakerClientProps {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  prefix: string;
  sections: SummaryMakerSection[];
}

/** Per-row lifecycle. "saved" means a summary is stored; it can be edited by
 *  hand, or replaced by selecting the item and generating again. */
type RowStatus = "empty" | "queued" | "generating" | "saved" | "skipped" | "failed";
type SaveState = "idle" | "saving" | "saved" | "error";
type GroupKey = "recommended" | "other";

interface RowState {
  /** Text currently in the textarea. */
  text: string;
  /** Last value persisted to the server — drives the dirty check and "has a summary". */
  saved: string;
  savedAt: string | null;
  status: RowStatus;
  message: string | null;
  saveState: SaveState;
}

/** Where the summary PDF stands after a generation finishes. */
type PdfState = "idle" | "updating" | "started" | "failed";

/** Two in flight at a time — enough to hide latency without hammering the AI provider. */
const CONCURRENCY = 2;

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Runs `task` over `items` with a fixed number of workers. */
async function runPool<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await task(item);
    }
  });
  await Promise.all(workers);
}

function StatusPill({ status, message }: { status: RowStatus; message: string | null }) {
  const base =
    "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap";

  switch (status) {
    case "generating":
      return (
        <span className={cn(base, "bg-info-bg text-info")}>
          <Loader2 className="size-3 animate-spin" />
          Generating…
        </span>
      );
    case "queued":
      return <span className={cn(base, "bg-muted text-muted-foreground")}>Queued</span>;
    case "skipped":
      return (
        <span className={cn(base, "bg-muted text-muted-foreground")} title={message ?? undefined}>
          <MinusCircle className="size-3" />
          Skipped
        </span>
      );
    case "failed":
      return (
        <span className={cn(base, "bg-danger-bg text-danger")} title={message ?? undefined}>
          <AlertTriangle className="size-3" />
          Failed
        </span>
      );
    default:
      return null;
  }
}

interface ConfirmState {
  targets: SummaryMakerItem[];
  /** Selected items whose attachment summaries are still being written. */
  pendingCount: number;
  /** Selected items that already have a summary, which the run replaces. */
  replaceCount: number;
}

export default function SummaryMakerClient({
  meetingId,
  meetingTitle,
  meetingDate,
  prefix,
  sections,
}: SummaryMakerClientProps) {
  const router = useRouter();
  const agendaHref = `${prefix}/meetings/${meetingId}/edit`;

  const allItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  const [rows, setRows] = useState<Record<string, RowState>>(() => {
    const initial: Record<string, RowState> = {};
    for (const item of allItems) {
      initial[item.id] = {
        text: item.itemSummary,
        saved: item.itemSummary,
        savedAt: item.itemSummaryAt,
        status: hasText(item.itemSummary) ? "saved" : "empty",
        message: null,
        saveState: "idle",
      };
    }
    return initial;
  });

  // The two groups. Which one an item lands in depends only on what it carries,
  // never on whether it has a summary yet, so a row does not jump groups when
  // it is generated.
  const groups = useMemo(() => {
    const pick = (keep: boolean) =>
      sections
        .map((s) => ({ ...s, items: s.items.filter((i) => recommendForSummary(i) === keep) }))
        .filter((s) => s.items.length > 0);
    const build = (key: GroupKey, title: string, list: SummaryMakerSection[]) => ({
      key,
      title,
      sections: list,
      items: list.flatMap((s) => s.items),
    });
    return [
      build("recommended", "Recommended", pick(true)),
      build("other", "Not recommended", pick(false)),
    ];
  }, [sections]);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Record<GroupKey, boolean>>(() => ({
    recommended: true,
    // Nothing recommended: the other group is all there is, so show it.
    other: !allItems.some((i) => recommendForSummary(i)),
  }));
  const [pending, setPending] = useState<Record<string, number>>({});
  const [running, setRunning] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [runResult, setRunResult] = useState<
    { generated: number; skipped: number; failed: number } | null
  >(null);
  const [pdf, setPdf] = useState<PdfState>("idle");
  const [error, setError] = useState<string | null>(null);

  const hasSummary = useCallback((itemId: string) => hasText(rows[itemId]?.saved ?? ""), [rows]);

  const dirty = useMemo(
    () => Object.values(rows).some((r) => r.text !== r.saved),
    [rows]
  );

  // Warn before losing unsaved edits or abandoning a run.
  useEffect(() => {
    if (!dirty && !running) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, running]);

  // router.push never fires `beforeunload`, so the guard above does not cover
  // Back to agenda / Close. Ask the same question in-page.
  const leaveToAgenda = () => {
    if (
      (dirty || running) &&
      !window.confirm(
        running
          ? "A summary run is still in progress. Leaving now interrupts it, and summaries not yet saved will be lost. Leave anyway?"
          : "You have unsaved summary edits. If you leave now they will be lost. Leave anyway?"
      )
    ) {
      return;
    }
    router.push(agendaHref);
  };

  // Which items still have attachment summaries in flight — those generate with
  // incomplete source material, so they start unselected and trigger a confirm
  // if the user picks them anyway. The recommended items still waiting on a
  // summary are pre-selected once that is known, never over a pick already made.
  useEffect(() => {
    let cancelled = false;
    const preselect = (map: Record<string, number>) => {
      if (cancelled) return;
      setPending(map);
      const ids = allItems
        .filter((i) => recommendForSummary(i) && !hasText(i.itemSummary) && !map[i.id])
        .map((i) => i.id);
      setSelected((prev) => (prev.size > 0 ? prev : new Set(ids)));
    };
    fetch(`${prefix}/api/meetings/${meetingId}/attachment-summary-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const map: Record<string, number> = {};
        for (const it of (json?.items ?? []) as { itemId: string; pending: number }[]) {
          if (it.pending > 0) map[it.itemId] = it.pending;
        }
        preselect(map);
      })
      .catch(() => preselect({}));
    return () => {
      cancelled = true;
    };
  }, [allItems, meetingId, prefix]);

  const patchRow = useCallback((itemId: string, patch: Partial<RowState>) => {
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], ...patch } }));
  }, []);

  const toggle = (itemId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  // Select all / Clear act on one group's items and leave the other group's
  // picks alone — each group has its own generation tile.
  const selectGroup = (items: SummaryMakerItem[]) =>
    setSelected((prev) => new Set([...prev, ...items.map((i) => i.id)]));
  const clearGroup = (items: SummaryMakerItem[]) =>
    setSelected((prev) => {
      const drop = new Set(items.map((i) => i.id));
      return new Set([...prev].filter((id) => !drop.has(id)));
    });

  const saveRow = useCallback(
    async (item: SummaryMakerItem) => {
      const row = rows[item.id];
      if (!row || row.text === row.saved) return;
      const text = row.text;
      patchRow(item.id, { saveState: "saving" });
      try {
        const res = await fetch(
          `${prefix}/api/meetings/${meetingId}/sections/${item.sectionId}/items/${item.id}`,
          {
            // The item route exposes PUT (undefined-guarded partial update),
            // not PATCH — sending only itemSummary leaves every other field
            // alone, the Private note included.
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ itemSummary: text }),
          }
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(body.error ?? `Could not save "${item.title}" (${res.status}).`);
          patchRow(item.id, { saveState: "error" });
          return;
        }
        patchRow(item.id, {
          saved: text,
          saveState: "saved",
          status: hasText(text) ? "saved" : "empty",
          message: null,
        });
        setTimeout(
          () =>
            setRows((prev) =>
              prev[item.id]?.saveState === "saved"
                ? { ...prev, [item.id]: { ...prev[item.id], saveState: "idle" } }
                : prev
            ),
          2000
        );
      } catch {
        setError("Could not reach the server. Your edit was not saved.");
        patchRow(item.id, { saveState: "error" });
      }
    },
    [meetingId, patchRow, prefix, rows]
  );

  // Rebuild the Summary PDF from the stored summaries. Runs by itself whenever a
  // generation finishes — there is no button for it. The route only starts the
  // rebuild (it runs in the background), so "started" is as much as this can say.
  const rebuildPdf = useCallback(async () => {
    setPdf("updating");
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/regenerate-summaries`, {
        method: "POST",
      });
      setPdf(res.ok ? "started" : "failed");
    } catch {
      setPdf("failed");
    }
  }, [meetingId, prefix]);

  // Generate (or regenerate) a single item. Writes the result straight to the
  // row and returns the outcome so the bulk runner can tally it. Shared by each
  // group's bulk run and each row's own Generate/Regenerate button.
  const generateOne = useCallback(
    async (item: SummaryMakerItem): Promise<"generated" | "skipped" | "failed"> => {
      patchRow(item.id, { status: "generating", message: null });
      try {
        const res = await fetch(
          `${prefix}/api/meetings/${meetingId}/sections/${item.sectionId}/items/${item.id}/generate-summary`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Explicit: the route still defaults to the Private note for
            // callers that send no body, and this page must never write there.
            body: JSON.stringify({ target: "itemSummary" }),
          }
        );
        const body = await res.json().catch(() => ({}));

        if (res.status === 422) {
          // Ceremonial items (roll call, adjournment) and anything else without
          // enough source material — a normal outcome, not an error. An
          // existing summary is left exactly as it was.
          patchRow(item.id, {
            status: hasText(rows[item.id]?.saved ?? "") ? "saved" : "skipped",
            message: body.error ?? "Not enough content to generate a summary.",
          });
          return "skipped";
        }
        if (!res.ok) {
          patchRow(item.id, {
            status: hasText(rows[item.id]?.saved ?? "") ? "saved" : "failed",
            message: body.error ?? `Generation failed (${res.status}).`,
          });
          return "failed";
        }

        const summary: string = body.data?.itemSummary ?? "";
        patchRow(item.id, {
          text: summary,
          saved: summary,
          savedAt: body.data?.itemSummaryAt ?? new Date().toISOString(),
          status: "saved",
          message: null,
          saveState: "idle",
        });
        // A generated item is done — drop it from the selection.
        setSelected((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        return "generated";
      } catch {
        patchRow(item.id, {
          status: hasText(rows[item.id]?.saved ?? "") ? "saved" : "failed",
          message: "Could not reach the server.",
        });
        return "failed";
      }
    },
    [meetingId, patchRow, prefix, rows]
  );

  const runGeneration = useCallback(
    async (targets: SummaryMakerItem[]) => {
      if (targets.length === 0) return;

      setRunning(true);
      setRunResult(null);
      setError(null);
      setPdf("idle");
      setRows((prev) => {
        const next = { ...prev };
        for (const t of targets) {
          next[t.id] = { ...next[t.id], status: "queued", message: null };
        }
        return next;
      });

      const tally = { generated: 0, skipped: 0, failed: 0 };
      await runPool(targets, CONCURRENCY, async (item) => {
        const outcome = await generateOne(item);
        tally[outcome] += 1;
      });

      setRunning(false);
      setRunResult(tally);
      if (tally.generated > 0) void rebuildPdf();
    },
    [generateOne, rebuildPdf]
  );

  // A single row's Generate/Regenerate button — regenerate overwrites any
  // existing summary (and unsaved edits) with a fresh one, by design.
  const regenerateRow = useCallback(
    async (item: SummaryMakerItem) => {
      setError(null);
      setRunResult(null);
      setPdf("idle");
      const outcome = await generateOne(item);
      setRunResult({
        generated: outcome === "generated" ? 1 : 0,
        skipped: outcome === "skipped" ? 1 : 0,
        failed: outcome === "failed" ? 1 : 0,
      });
      if (outcome === "generated") void rebuildPdf();
    },
    [generateOne, rebuildPdf]
  );

  // Start a group's run. Replacing a stored summary destroys any edits made to
  // it, and generating before attachments finish leaves the contents out of the
  // summary — either way the user is asked first.
  const startGeneration = (items: SummaryMakerItem[]) => {
    const targets = items.filter((i) => selected.has(i.id));
    if (targets.length === 0) return;
    const pendingCount = targets.filter((i) => pending[i.id]).length;
    const replaceCount = targets.filter((i) => hasSummary(i.id)).length;
    if (pendingCount > 0 || replaceCount > 0) {
      setConfirm({ targets, pendingCount, replaceCount });
      return;
    }
    void runGeneration(targets);
  };

  // The one number at the top: recommended items that have a summary.
  const recommended = groups[0];
  const recommendedDone = recommended.items.filter((i) => hasSummary(i.id)).length;

  const renderSections = (list: SummaryMakerSection[]) =>
    list.map((section) => {
      const { prefix: sectionNumber, name: sectionName } = splitTitle(section.title);
      return (
        <div key={section.id}>
          {/* Section bar — the same number badge and warm band the Draft Minutes
              form puts over each of its cards. */}
          <div className="flex min-h-12 items-center gap-3 bg-surface-warm px-3 py-3.5 md:px-5">
            {sectionNumber && (
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-[1.125rem] font-medium leading-[0] text-primary-foreground">
                <span className="translate-x-[0.5px] leading-none">{sectionNumber}</span>
              </span>
            )}
            <h3 className="min-w-0 flex-1 truncate text-[1rem] font-medium text-text-secondary">
              {sectionName}
            </h3>
            {section.isPrivate && (
              <span className="inline-flex items-center gap-1 rounded-full bg-private-bg px-2 py-0.5 text-[0.625rem] font-medium text-private">
                <Lock className="size-2.5" />
                Private
              </span>
            )}
          </div>

          <div className="divide-y divide-surface-warm">
            {section.items.map((item) => {
              const row = rows[item.id];
              const busy = row.status === "queued" || row.status === "generating";
              const rowGenerating = row.status === "generating";
              const isSaving = row.saveState === "saving";
              const isDirty = row.text !== row.saved;
              const hasContent = hasText(row.text);
              const done = hasSummary(item.id);
              const pendingCount = pending[item.id] ?? 0;

              return (
                <div key={item.id} className="px-3 pb-3 pt-3 md:px-5">
                  {/* The item, as a grey tile — 54px, muted fill, like an item
                      tile on the Draft Minutes form. Every item can be ticked;
                      ticking one that already has a summary replaces it. */}
                  <div className="flex min-h-[54px] items-center gap-3 rounded-lg bg-[hsl(var(--shad-muted))] px-3 py-2 md:px-4">
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      onChange={() => toggle(item.id)}
                      disabled={running}
                      aria-label={`Select ${item.letter} ${item.title}`}
                      className="size-[18px] shrink-0 cursor-pointer accent-[var(--primary-700)] disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <p className="min-w-0 flex-1 text-[1rem] text-foreground">
                      {item.letter && <span className="text-text-muted">{item.letter} </span>}
                      {item.title}
                      {item.recommendedActionType === "ROLL_CALL" && (
                        <span className="ml-2 inline-flex items-center rounded-full bg-card px-2 py-0.5 text-[0.625rem] font-medium text-muted-foreground">
                          Roll call
                        </span>
                      )}
                      {item.isPrivate && (
                        <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-private-bg px-2 py-0.5 text-[0.625rem] font-medium text-private">
                          <Lock className="size-2.5" />
                          Private
                        </span>
                      )}
                    </p>
                    <StatusPill status={row.status} message={row.message} />
                    <span className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
                      {recommendationReason(item)}
                    </span>
                  </div>

                  {pendingCount > 0 && (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
                      <AlertTriangle className="size-3 shrink-0" />
                      {pendingCount} {pendingCount === 1 ? "attachment is" : "attachments are"} still
                      processing — the summary may be incomplete.
                    </p>
                  )}
                  {row.message && (row.status === "skipped" || row.status === "failed") && (
                    <p className="mt-2 text-xs text-muted-foreground">{row.message}</p>
                  )}

                  <h4 className="mb-2 mt-4 flex items-center gap-2 font-display text-base font-bold text-primary-900">
                    <Bot aria-hidden className="size-4 shrink-0" />
                    Summary
                  </h4>
                  <DescriptionEditor
                    value={row.text}
                    disabled={busy}
                    placeholder="No summary yet."
                    minHeight="3rem"
                    onChange={(v) => patchRow(item.id, { text: v, saveState: "idle" })}
                  />

                  {/* Generate/Regenerate, then Save. The Save button doubles as
                      the saved/unsaved status. */}
                  <div className="mt-2 flex items-center justify-end gap-2">
                    {row.savedAt && (
                      <span className="mr-1 text-xs text-muted-foreground">
                        Generated {formatTimestamp(row.savedAt)}
                      </span>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void regenerateRow(item)}
                      disabled={running || busy || isSaving}
                    >
                      {rowGenerating ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Bot className="size-4" />
                      )}
                      {rowGenerating ? "Generating…" : done ? "Regenerate" : "Generate"}
                    </Button>

                    {isSaving ? (
                      <Button size="sm" variant="outline" disabled>
                        <Loader2 className="size-4 animate-spin" />
                        Saving…
                      </Button>
                    ) : isDirty ? (
                      <Button
                        size="sm"
                        variant={row.saveState === "error" ? "outline" : "default"}
                        className={
                          row.saveState === "error" ? "border-danger text-danger" : undefined
                        }
                        onClick={() => void saveRow(item)}
                        disabled={busy}
                      >
                        {row.saveState === "error" ? "Retry save" : "Save"}
                      </Button>
                    ) : hasContent ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled
                        className="border-success bg-success-bg text-success hover:bg-success-bg hover:text-success disabled:opacity-100"
                      >
                        <Check className="size-4" />
                        Saved
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" disabled>
                        Save
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    });

  const renderGroup = (group: (typeof groups)[number]) => {
    if (group.items.length === 0) return null;
    const isOpen = open[group.key];
    const done = group.items.filter((i) => hasSummary(i.id)).length;
    const picked = group.items.filter((i) => selected.has(i.id));
    const replacing = picked.filter((i) => hasSummary(i.id)).length;

    return (
      <section
        key={group.key}
        className="mt-5 overflow-hidden rounded-2xl bg-card shadow-md"
        aria-label={group.title}
      >
        <button
          type="button"
          onClick={() => setOpen((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
          aria-expanded={isOpen}
          className="flex min-h-12 w-full items-center gap-3 bg-surface-warm px-3 py-3.5 text-left hover:brightness-[0.98] md:px-5"
        >
          {isOpen ? (
            <ChevronDown className="size-4 shrink-0" />
          ) : (
            <ChevronRight className="size-4 shrink-0" />
          )}
          <span className="text-[1rem] font-semibold text-text-secondary">{group.title}</span>
          <span
            className={cn(
              "ml-auto whitespace-nowrap text-sm font-semibold",
              done > 0 ? "text-success" : "text-muted-foreground"
            )}
          >
            {done} of {group.items.length} done
          </span>
        </button>

        {isOpen && (
          <div>
            {/* This group's own generation tile. */}
            <div className="mx-3 mt-4 flex min-h-[54px] flex-wrap items-center justify-between gap-3 rounded-lg bg-[hsl(var(--shad-muted))] px-4 py-2.5 md:mx-5">
              <div className="min-w-0 text-sm font-medium text-foreground">
                {picked.length === 0 ? (
                  <>
                    Nothing selected
                    {group.key !== "other" && (
                      <p className="text-xs font-normal text-muted-foreground">
                        Tick the items you want summarized.
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    {picked.length} selected
                    {replacing > 0 && (
                      <p className="text-xs font-normal text-warning">
                        {replacing} already {replacing === 1 ? "has a summary, which" : "have summaries, which"}{" "}
                        will be replaced.
                      </p>
                    )}
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => selectGroup(group.items)}
                  disabled={running || picked.length === group.items.length}
                >
                  Select all
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => clearGroup(group.items)}
                  disabled={running || picked.length === 0}
                >
                  Clear
                </Button>
                <Button
                  size="sm"
                  onClick={() => startGeneration(group.items)}
                  disabled={running || picked.length === 0}
                >
                  {running ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Bot className="size-4" />
                  )}
                  {running
                    ? "Generating…"
                    : picked.length === 0
                      ? "Generate summaries"
                      : `Generate ${picked.length} ${picked.length === 1 ? "summary" : "summaries"}`}
                </Button>
              </div>
            </div>

            <div className="mt-4 pb-2">{renderSections(group.sections)}</div>
          </div>
        )}
      </section>
    );
  };

  const headline =
    recommended.items.length === 0
      ? "No items are recommended for a summary yet."
      : `${recommendedDone} out of ${recommended.items.length} recommended summaries are completed.`;

  const pdfLine =
    pdf === "updating"
      ? "Updating the summary PDF…"
      : pdf === "started"
        ? "Summary PDF is being updated."
        : pdf === "failed"
          ? "Could not start the summary PDF update."
          : null;

  return (
    <div data-content-column className="mx-auto w-full max-w-4xl px-4 pb-8 md:px-6">
      <EditorHeader
        title="AI Summary Maker"
        backLabel="Back to agenda"
        closeLabel="Close Summary Maker"
        onLeave={leaveToAgenda}
        onLeaveIntent={() => router.prefetch(agendaHref)}
        // The progress tile docks right beneath and marks where the page
        // scrolls under, so the header draws no hairline of its own.
        edge={false}
        actions={<MeetingDateTile date={meetingDate} meetingTitle={meetingTitle} />}
      />

      {/* The one number: recommended items that have a summary. Pinned under the
          header so it stays in view while the groups below scroll. */}
      <div className="sticky top-[calc(3.5rem+var(--editor-header-h,0px))] z-10 -mx-4 bg-surface px-4 pb-3 md:top-[var(--editor-header-h,0px)] md:-mx-6 md:px-6">
        <div className="rounded-2xl bg-card px-5 py-3.5 shadow-md">
          <p className="text-[1.0625rem] font-semibold text-foreground">{headline}</p>
          {recommended.items.length > 0 && (
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={recommended.items.length}
              aria-valuenow={recommendedDone}
              aria-label="Recommended summaries completed"
              className="mt-2.5 h-2 overflow-hidden rounded-full bg-[hsl(var(--shad-muted))]"
            >
              <div
                className="h-full rounded-full bg-success transition-[width] duration-500"
                style={{ width: `${(100 * recommendedDone) / recommended.items.length}%` }}
              />
            </div>
          )}
          <div aria-live="polite">
            {(runResult || pdfLine) && !running && (
              <p className="mt-2.5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                {runResult && (
                  <span>
                    {runResult.generated} generated
                    {runResult.skipped > 0 && ` · ${runResult.skipped} skipped`}
                    {runResult.failed > 0 && ` · ${runResult.failed} failed`}
                    {pdfLine && "."}
                  </span>
                )}
                {pdfLine && (
                  <span className={cn(pdf === "failed" && "text-danger")}>
                    {pdf === "updating" && <Loader2 className="mr-1 inline size-3 animate-spin" />}
                    {pdf === "started" && <Check className="mr-1 inline size-3 text-success" />}
                    {pdfLine}
                  </span>
                )}
                {pdf === "failed" && (
                  <button
                    type="button"
                    onClick={() => void rebuildPdf()}
                    className="font-medium text-primary-800 underline-offset-2 hover:underline"
                  >
                    Try again
                  </button>
                )}
              </p>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-danger bg-danger-bg px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {groups.every((g) => g.items.length === 0) && (
        <p className="mt-6 text-sm text-muted-foreground">This agenda has no items yet.</p>
      )}
      {groups.map(renderGroup)}

      {/* Confirm before replacing summaries or generating over unfinished attachments */}
      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="flex flex-col gap-4 p-6">
          <DialogHeader>
            <DialogTitle>
              {confirm && confirm.replaceCount > 0 ? "Replace existing summaries?" : "Attachments still processing"}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                {confirm && confirm.replaceCount > 0 && (
                  <p>
                    {confirm.replaceCount} selected{" "}
                    {confirm.replaceCount === 1 ? "item already has a summary" : "items already have summaries"}.
                    Generating replaces {confirm.replaceCount === 1 ? "it" : "them"}, including any edits
                    you made.
                  </p>
                )}
                {confirm && confirm.pendingCount > 0 && (
                  <p>
                    {confirm.pendingCount} selected{" "}
                    {confirm.pendingCount === 1 ? "item has" : "items have"} attachments whose AI
                    summaries haven&apos;t finished, so those summaries won&apos;t include the
                    attachment contents. You can Regenerate them once the attachments finish.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const targets = confirm?.targets ?? [];
                setConfirm(null);
                void runGeneration(targets);
              }}
            >
              {confirm && confirm.replaceCount > 0 ? "Replace and generate" : "Generate anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
