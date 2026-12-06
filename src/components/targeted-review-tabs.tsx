"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Bot, ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

// Loaded client-only — the viewer pulls in pdfjs, which touches browser
// globals. Same lazy pattern as the Policy Library's own source drawer.
const DocumentViewer = dynamic(() => import("@/components/document-viewer"), {
  ssr: false,
});

export type TargetedReviewKind = "legal" | "learning" | "contract" | "questions";

type JobStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

interface ModelHalf {
  model: string;
  text: string;
}

/** Matches src/ee/policies/answer.ts's PolicyCitation — kept as a separate,
 *  structurally-identical type here rather than importing across the client
 *  boundary from EE server code. */
interface Citation {
  documentId: string;
  documentTitle: string;
  policyNumber: string | null;
  policyTitle: string | null;
  pageNumber: number;
  excerpt: string;
}

/**
 * Matches agendaItemReviews.content across all four kinds, which differ in
 * two ways the render logic shouldn't have to care about:
 *
 * - How many models ran. Every kind now runs one (`model`/`text`). LEGAL
 *   and CONTRACT rows saved before they moved to one model hold two
 *   (`modelA`/`modelB`), which still render as two cards.
 * - What grounded them. LEGAL and CONTRACT both cite specific passages
 *   (`sources`, one pill each) — retrieved excerpts for Legal, the contract
 *   excerpts the models reported drawing on for Contract. LEARNING reads one
 *   whole marked document and cites it as a single pill (`source`). QUESTIONS
 *   grounds on nothing but the item itself and sets neither, so its pill row
 *   is empty.
 *
 * halvesFor() and sourcesFor() below normalize both axes, so everything
 * downstream renders one shape.
 */
interface ReviewContent {
  modelA?: ModelHalf | null;
  modelB?: ModelHalf | null;
  model?: string;
  text?: string;
  sources?: Citation[];
  source?: { documentId: string; documentTitle: string } | null;
}

/** One rendered result card: the model's output, and what to call it. */
interface ReviewHalf {
  half: ModelHalf | null;
  label: string;
}

/** Normalizes one- and two-model content into a list of result cards. */
function halvesFor(content: ReviewContent): ReviewHalf[] {
  if (content.model && content.text) {
    // Single-model kinds get no "Model A" label — there is nothing to
    // distinguish it from, and an A with no B reads like a missing half.
    return [{ half: { model: content.model, text: content.text }, label: "Result" }];
  }
  return [
    { half: content.modelA ?? null, label: "Model A" },
    { half: content.modelB ?? null, label: "Model B" },
  ];
}

/** Normalizes passage-level and whole-document grounding into one pill list. */
function sourcesFor(content: ReviewContent): Citation[] {
  if (content.sources) return content.sources;
  if (content.source) {
    return [
      {
        documentId: content.source.documentId,
        documentTitle: content.source.documentTitle,
        policyNumber: null,
        policyTitle: null,
        pageNumber: 1,
        excerpt: "",
      },
    ];
  }
  return [];
}

interface ViewerState {
  documentId: string;
  title: string;
  page: number;
}

/**
 * Deliberately drops the page number — see the identical note on
 * policies-client.tsx's citationLabel. The pill still opens the viewer to
 * the right physical page; it just doesn't advertise a page number a reader
 * could check against the document's own (often differently numbered) pages.
 */
function citationLabel(c: Citation): string {
  const heading = [c.policyNumber, c.policyTitle].filter(Boolean).join(" ");
  return heading || c.documentTitle;
}

interface KindState {
  content: ReviewContent | null;
  generatedAt: string | null;
  jobStatus: JobStatus | null;
  errorMessage: string | null;
  /** When the job row was created, for the stall check below. */
  jobStartedAt: string | null;
}

const EMPTY_STATE: KindState = {
  content: null,
  generatedAt: null,
  jobStatus: null,
  errorMessage: null,
  jobStartedAt: null,
};

const POLL_INTERVAL_MS = 3000;

/**
 * How long a job may sit PENDING or PROCESSING before this panel stops calling
 * it "generating" and calls it stalled.
 *
 * A real run is two model calls and finishes inside a minute. Nothing on the
 * server ever times a job out, so before this existed a workflow that never
 * executed — the runtime never picked it up, or its first step died before it
 * could mark the job failed — left the tab spinning indefinitely, and the only
 * signal a user got was that it had been a while. Ten minutes is far outside a
 * healthy run and far inside "I have been staring at this."
 */
const STALL_AFTER_MS = 10 * 60 * 1000;

function isStalled(state: KindState, now: number): boolean {
  if (!isInFlight(state.jobStatus)) return false;
  if (!state.jobStartedAt) return false;
  const started = new Date(state.jobStartedAt).getTime();
  if (Number.isNaN(started)) return false;
  return now - started > STALL_AFTER_MS;
}

// One entry per tab, in display order. `available` gates whether the tab has
// a working generator behind it yet — all four do now. A kind added here
// without one stays visible and says so, rather than disappearing and
// leaving people wondering where it went.
const TABS: { kind: TargetedReviewKind; label: string; available: boolean }[] = [
  { kind: "legal", label: "Legal", available: true },
  { kind: "learning", label: "Learning", available: true },
  { kind: "contract", label: "Contract", available: true },
  { kind: "questions", label: "Questions", available: true },
];

const DB_KIND_TO_TAB: Record<string, TargetedReviewKind> = {
  LEGAL: "legal",
  LEARNING: "learning",
  CONTRACT: "contract",
  QUESTIONS: "questions",
};

function isInFlight(status: JobStatus | null): boolean {
  return status === "PENDING" || status === "PROCESSING";
}

/**
 * Tabbed panel of targeted AI reviews for one agenda item — additional,
 * opt-in lenses (legal risk flags, teaching-and-learning research, teacher
 * contract conflicts, the questions a board member will ask) alongside the
 * general Private note. Board-only, same gating as the Private note's own AI
 * buttons: canEdit + admin-or-above + Pro. Each tab starts blank with a
 * Generate button and no text field.
 *
 * Generation runs as a durable workflow, not a request this component waits
 * on — POST returns a jobId immediately, and this component polls GET until
 * the job completes. That's what makes it survive a closed tab: reloading
 * the page re-fetches the same in-flight job's status and resumes polling
 * instead of losing track of it.
 */
export default function TargetedReviewTabs({
  meetingId,
  sectionId,
  itemId,
  prefix,
  canEdit,
  isSuperuser,
  isProEnabled,
  aiTargetedReviewEnabled,
}: {
  meetingId: string;
  sectionId: string;
  itemId: string;
  prefix: string;
  canEdit: boolean;
  isSuperuser: boolean;
  isProEnabled: boolean;
  aiTargetedReviewEnabled: boolean;
}) {
  const [activeTab, setActiveTab] = useState<TargetedReviewKind>("legal");
  const [kinds, setKinds] = useState<Record<TargetedReviewKind, KindState>>({
    legal: EMPTY_STATE,
    learning: EMPTY_STATE,
    contract: EMPTY_STATE,
    questions: EMPTY_STATE,
  });
  const [starting, setStarting] = useState<TargetedReviewKind | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  // Always starts collapsed — this is a secondary, opt-in lens most edits to
  // an item never need, and the tile shouldn't compete with Description/
  // Private note for attention on every visit.
  const [open, setOpen] = useState(false);

  const reviewsUrl = `${prefix}/api/meetings/${meetingId}/sections/${sectionId}/items/${itemId}/reviews`;

  // A Pro, superuser-only, edit-permission surface — the routes behind it admit
  // nobody else (AI_REVIEW_ROLES), so an ADMIN would be shown a tab that 403s.
  // Decided before the effects below: the early `return null` further down
  // hides the tile but cannot stop a hook that already ran, and the mount
  // fetch used to fire for every viewer of the item editor — one 403 per item
  // a non-superuser opened.
  const visible = isProEnabled && canEdit && isSuperuser && aiTargetedReviewEnabled;

  const refresh = useCallback(async (): Promise<void> => {
    const res = await fetch(reviewsUrl);
    const json = await res.json().catch(() => null);
    const next: Record<TargetedReviewKind, KindState> = {
      legal: { ...EMPTY_STATE },
      learning: { ...EMPTY_STATE },
      contract: { ...EMPTY_STATE },
      questions: { ...EMPTY_STATE },
    };
    if (json?.reviews) {
      for (const r of json.reviews as { kind: string; content: ReviewContent; generatedAt: string }[]) {
        const tab = DB_KIND_TO_TAB[r.kind];
        if (tab) next[tab] = { ...next[tab], content: r.content, generatedAt: r.generatedAt };
      }
    }
    if (json?.jobs) {
      for (const [kindKey, job] of Object.entries(
        json.jobs as Record<
          string,
          { status: JobStatus; errorMessage: string | null; createdAt: string | null }
        >
      )) {
        const tab = kindKey as TargetedReviewKind;
        if (tab in next) {
          next[tab] = {
            ...next[tab],
            jobStatus: job.status,
            errorMessage: job.errorMessage,
            jobStartedAt: job.createdAt ?? null,
          };
        }
      }
    }
    setKinds(next);
  }, [reviewsUrl]);

  // Load on mount, and resume polling if a job was already in flight when
  // the page loaded (a reload or a re-opened tab, not just a fresh visit).
  useEffect(() => {
    if (!visible) return;
    refresh().catch(() => {});
  }, [refresh, visible]);

  // Poll while anything is in flight; stop as soon as nothing is.
  useEffect(() => {
    // A stalled job is deliberately excluded: it is still "in flight" as far
    // as the row is concerned, but nothing is coming, and polling it every
    // three seconds forever is how one stuck workflow turned into an
    // afternoon of requests.
    const now = Date.now();
    const anyLive = Object.values(kinds).some(
      (s) => isInFlight(s.jobStatus) && !isStalled(s, now)
    );
    if (!anyLive) return;
    const timer = setInterval(() => {
      refresh().catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [kinds, refresh]);

  // Each run is a paid AI call. `starting` only disables the buttons after the
  // next render, so a fast double-click started two; the ref refuses the second.
  const startInFlight = useRef(false);

  const generate = useCallback(
    async (kind: TargetedReviewKind) => {
      if (startInFlight.current) return;
      startInFlight.current = true;
      setStartError(null);
      setStarting(kind);
      try {
        const res = await fetch(reviewsUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setStartError(json?.error || "Could not start this review.");
          return;
        }
        // Reflect PENDING immediately rather than waiting for the first poll,
        // so the button switches to a spinner right away.
        setKinds((prev) => ({
          ...prev,
          [kind]: { ...prev[kind], jobStatus: "PENDING", errorMessage: null },
        }));
      } catch {
        setStartError("Could not start this review.");
      } finally {
        startInFlight.current = false;
        setStarting(null);
      }
    },
    [reviewsUrl]
  );

  // Not a superuser on a Pro district with edit rights, or the district turned
  // targeted reviews off in Settings → AI Tools: nothing to offer, no tile.
  if (!visible) return null;

  const active = TABS.find((t) => t.kind === activeTab)!;
  const state = kinds[activeTab];
  const stalled = isStalled(state, Date.now());
  // A stalled job must not read as busy: the Generate button has to come back
  // so the user can retry without hunting for a way to clear it.
  const inFlight = (isInFlight(state.jobStatus) && !stalled) || starting === activeTab;

  return (
    <div
      className="-mx-4 rounded-lg px-4 py-5 md:-mx-5 md:px-5"
      data-testid="targeted-review-tabs"
      style={{ background: "var(--private-bg-soft)" }}
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button type="button" className="flex w-full items-center justify-between gap-2 text-left">
            <span
              className="flex items-center gap-1.5 text-xl font-medium"
              style={{ color: "var(--private)" }}
            >
              Targeted AI reviews
              <Bot className="size-5 shrink-0" strokeWidth={2.4} aria-hidden />
              <span className="text-sm font-normal" style={{ color: "var(--text-muted)" }}>
                (beta)
              </span>
            </span>
            <ChevronDown
              className="size-4 shrink-0 transition-transform"
              style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)", color: "var(--text-muted)" }}
              aria-hidden
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
      {/* Scrolls rather than clipping: four tabs already sit within a few px of
          a phone's width, and the "generating…" suffix below widens one of them
          mid-run — so a fixed row silently traps whichever tab is last (it did
          exactly that to Questions). Tighter type and padding under md keeps all
          four visible at rest, and the scroll is there for the suffix and for
          the fifth lens. Same overflow-x-auto pattern as the Recommended Action
          segmented control in item-editor-client.tsx. */}
      <div
        className="mt-4 flex gap-1 border-b overflow-x-auto"
        style={{ borderColor: "var(--border)" }}
      >
        {TABS.map((t) => (
          <button
            key={t.kind}
            type="button"
            onClick={() => setActiveTab(t.kind)}
            className="shrink-0 whitespace-nowrap px-2.5 py-2 text-[0.8125rem] font-medium transition-colors md:px-3 md:text-sm"
            style={{
              color: activeTab === t.kind ? "var(--text)" : "var(--text-muted)",
              borderBottom: activeTab === t.kind ? "2px solid var(--primary-600)" : "2px solid transparent",
            }}
          >
            {t.label}
            {!t.available && (
              <span className="ml-1.5 text-[0.65rem] font-normal" style={{ color: "var(--text-muted)" }}>
                (coming soon)
              </span>
            )}
            {t.available && isInFlight(kinds[t.kind].jobStatus) && (
              <span className="ml-1.5 text-[0.65rem] font-normal" style={{ color: "var(--primary-600)" }}>
                generating…
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="mt-3">
        {!active.available ? (
          <div
            className="p-4 rounded-lg text-sm italic"
            style={{ background: "var(--surface)", color: "var(--text-muted)" }}
          >
            {active.label} review is not available yet.
          </div>
        ) : state.content ? (
          <div>
            {/* Model A above Model B rather than side by side — two columns
                meant scanning half a review, jumping to the top of the other
                column, then back, instead of reading one result and moving to
                the next. Stacked reads top to bottom like the rest of the
                page. */}
            <div className="grid grid-cols-1 gap-3">
              {halvesFor(state.content).map((h) => (
                <ModelHalfCard
                  key={h.label}
                  half={h.half}
                  label={h.label}
                  numbered={active.kind === "questions"}
                />
              ))}
            </div>
            {sourcesFor(state.content).length > 0 && (
              <div className="mt-3 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
                <p
                  className="text-[11px] uppercase tracking-wide mb-1.5"
                  style={{ color: "var(--text-muted)" }}
                >
                  Sources
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {sourcesFor(state.content).map((c, i) => {
                    const isOpen = viewer?.documentId === c.documentId && viewer?.page === c.pageNumber;
                    return (
                      <button
                        key={`${c.documentId}-${c.pageNumber}-${i}`}
                        type="button"
                        onClick={() =>
                          setViewer({ documentId: c.documentId, title: c.documentTitle, page: c.pageNumber })
                        }
                        title={c.excerpt}
                        aria-pressed={isOpen}
                        className={cn(
                          "rounded-full border border-border bg-muted px-3 py-1.5 text-left text-xs font-semibold transition-colors hover:bg-muted/70",
                          isOpen && "border-accent-200 bg-accent-100 text-accent-600"
                        )}
                      >
                        {citationLabel(c)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => generate(active.kind)}
              disabled={inFlight}
              className="mt-2 flex items-center gap-1.5 text-xs font-medium disabled:opacity-60"
              style={{ color: "var(--text-muted)" }}
            >
              {inFlight ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
              ) : (
                <Bot className="w-3.5 h-3.5" strokeWidth={2} />
              )}
              {inFlight ? "Regenerating…" : "Regenerate"}
            </button>
          </div>
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-2 p-6 rounded-lg"
            style={{ border: "1px dashed var(--border)" }}
          >
            <button
              type="button"
              onClick={() => generate(active.kind)}
              disabled={inFlight}
              className="bd-border flex items-center gap-2 px-4 py-2.5 rounded-lg font-medium transition-all duration-200 disabled:opacity-60"
              style={{ background: "var(--surface)", color: "var(--text-muted)", fontSize: "0.875rem" }}
            >
              {inFlight ? (
                <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
              ) : (
                <Bot className="w-4 h-4" strokeWidth={2} />
              )}
              {inFlight ? "Generating…" : `Generate ${active.label} Review`}
            </button>
            {state.jobStatus === "FAILED" && state.errorMessage && (
              <p className="text-xs" style={{ color: "var(--danger)" }}>
                {state.errorMessage}
              </p>
            )}
            {/* A job the server still calls PENDING or PROCESSING but that has
                been sitting far too long. Said plainly rather than left as a
                spinner: the run is not coming back, and the only useful thing
                to tell someone is that they can start another one. */}
            {stalled && (
              <p className="text-xs text-center" style={{ color: "var(--danger)" }}>
                This review stalled and never finished. Generating it again is safe.
              </p>
            )}
            {startError && (
              <p className="text-xs" style={{ color: "var(--danger)" }}>
                {startError}
              </p>
            )}
          </div>
        )}
      </div>
        </CollapsibleContent>
      </Collapsible>

      {viewer && (
        <div className="fixed inset-0 md:inset-y-0 md:left-auto md:right-0 z-40 flex flex-col border-l border-border bg-background shadow-xl md:w-[600px]">
          <DocumentViewer
            key={`${viewer.documentId}-${viewer.page}`}
            attachmentId={viewer.documentId}
            fileUrl={`/api/policies/documents/${viewer.documentId}/file`}
            initialPage={viewer.page}
            fileName={viewer.title}
            mimeType="application/pdf"
            summaryEnabled={false}
            fillHeight
            onClose={() => setViewer(null)}
          />
        </div>
      )}
    </div>
  );
}

function ModelHalfCard({
  half,
  label,
  numbered,
}: {
  half: ModelHalf | null;
  label: string;
  /** Board Questions stores one <p> per question (see the prompt's own
   *  instruction to write each as its own paragraph) — numbering them here
   *  is a pure CSS counter over that existing markup, not a reparse, so it
   *  applies to reviews generated before this changed too. */
  numbered?: boolean;
}) {
  return (
    <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--border)" }}>
      <div
        className="px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.06em]"
        style={{ background: "var(--surface)", color: "var(--text-muted)" }}
      >
        {label}
        {half?.model && <span className="ml-1.5 font-normal normal-case">· {half.model}</span>}
      </div>
      {half ? (
        <div
          className={cn("px-3.5 py-3 leading-relaxed", numbered && "review-numbered-questions")}
          style={{ background: "var(--card)", color: "var(--text)", fontSize: "0.9375rem" }}
          dangerouslySetInnerHTML={{ __html: half.text }}
        />
      ) : (
        <div
          className="px-3.5 py-3 text-sm italic"
          style={{ background: "var(--card)", color: "var(--text-muted)" }}
        >
          This model did not return a result.
        </div>
      )}
    </div>
  );
}
