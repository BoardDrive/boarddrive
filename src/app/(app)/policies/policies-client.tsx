"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  History,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import type { Role } from "@/lib/types";
import { useRole } from "@/lib/role-context";
import { canManagePolicies } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { PolicyAnswerMeta, PolicyDocument } from "@/lib/policies/types";
import { AiRunMeta } from "@/components/ai-run-meta";
import BoardDriveLoader from "@/components/boarddrive-loader";
import { parseAnswerBlocks } from "@/lib/policies/answer-blocks";
import { cn } from "@/lib/utils";
import { useTypewriter } from "@/lib/use-typewriter";

// Loaded client-only — the viewer pulls in pdfjs, which touches browser globals.
const DocumentViewer = dynamic(() => import("@/components/document-viewer"), {
  ssr: false,
});

/**
 * Example questions offered on the resting hero, the way the help panel offers
 * its top topics. Deliberately generic board-governance questions rather than
 * anything district-specific: a pill only fills the box, so a district whose
 * manual has nothing to say on one loses nothing by seeing it, and the set
 * teaches the shape of question the library can answer.
 */
const STARTER_QUESTIONS = [
  "What is the public comment procedure at board meetings?",
  "How much notice is required for a special meeting?",
  "How are board vacancies filled?",
  "What is the policy on staff travel reimbursement?",
];

interface Citation {
  documentId: string;
  documentTitle: string;
  policyNumber: string | null;
  policyTitle: string | null;
  pageNumber: number;
  excerpt: string;
}

interface Answer {
  answer: string;
  citations: Citation[];
  answered: boolean;
  /** Absent on answers saved before the run meta was recorded. */
  meta?: PolicyAnswerMeta;
}

interface ChatEntry {
  id: string | null;
  question: string;
  result: Answer;
}

interface SavedItem {
  id: string;
  title: string;
  /** The question as typed. Absent on rows saved before the rail showed it. */
  question?: string;
  createdAt: string;
}

interface ViewerState {
  documentId: string;
  title: string;
  page: number;
}

/** null = search every indexed document; otherwise restrict to these ids. */
type DocumentScope = string[] | null;

/** Reveal pace for the "Searching…" placeholder — deliberately slow, since
 *  it exists to be read while the real answer is still on its way. */
const SEARCHING_TYPE_INTERVAL_MS = 32;
/** Reveal pace for the streamed answer itself — smooth but brisk. */
const ANSWER_TYPE_INTERVAL_MS = 16;
/** Question length shown in the "Searching…" line before it's truncated. */
const SEARCHING_QUESTION_PREVIEW_CHARS = 70;

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * Deliberately drops the page number — printed pagination in these manuals
 * often doesn't match the PDF's physical page order (front matter, per-policy
 * "Page 1 of 3" resets), so a number here would just be a wrong-looking
 * claim. The pill still opens the viewer to the right physical page; it just
 * doesn't advertise a page number a reader could check against the document.
 */
function citationLabel(c: Citation): string {
  const heading = [c.policyNumber, c.policyTitle].filter(Boolean).join(" ");
  return heading || c.documentTitle;
}

function scopeLabel(scope: DocumentScope, documents: PolicyDocument[]): string {
  if (!scope || scope.length === 0) return "All documents";
  if (scope.length === 1) {
    const doc = documents.find((d) => d.id === scope[0]);
    return doc?.title ?? "1 document";
  }
  return `${scope.length} documents`;
}

function isDocSelected(scope: DocumentScope, id: string): boolean {
  if (!scope) return true;
  return scope.includes(id);
}

function DocumentScopePicker({
  documents,
  scope,
  onChange,
  disabled,
}: {
  documents: PolicyDocument[];
  scope: DocumentScope;
  onChange: (scope: DocumentScope) => void;
  disabled?: boolean;
}) {
  const ready = documents.filter((d) => d.status === "READY");
  const searchingAll = !scope || scope.length === 0;

  function selectAll() {
    onChange(null);
  }

  function toggleDoc(id: string) {
    if (searchingAll) {
      onChange([id]);
      return;
    }
    if (scope!.includes(id)) {
      const next = scope!.filter((x) => x !== id);
      onChange(next.length === 0 ? null : next);
      return;
    }
    onChange([...scope!, id]);
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || ready.length === 0}
          className="shrink-0 gap-1.5 w-full sm:max-w-[220px] sm:w-auto justify-between font-normal"
          aria-label="Choose which documents to search"
        >
          <span className="truncate">{scopeLabel(scope, documents)}</span>
          <ChevronDown className="w-4 h-4 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(20rem,calc(100vw-2rem))] p-2"
      >
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          Limit answers to specific manuals, or search everything.
        </p>
        <button
          type="button"
          onClick={selectAll}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent",
            searchingAll && "bg-accent"
          )}
        >
          <span
            className={cn(
              "flex h-4 w-4 shrink-0 items-center justify-center rounded border border-border",
              searchingAll && "border-primary bg-primary text-primary-foreground"
            )}
          >
            {searchingAll && <Check className="h-3 w-3" />}
          </span>
          <span className="font-medium">All documents</span>
        </button>
        {ready.length > 0 && (
          <div className="my-1 border-t border-border" role="separator" />
        )}
        <div className="max-h-56 overflow-auto space-y-0.5">
          {ready.map((doc) => {
            const selected = isDocSelected(scope, doc.id);
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => toggleDoc(doc.id)}
                className={cn(
                  "flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent",
                  !searchingAll && selected && "bg-accent/70"
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border border-border",
                    selected && "border-primary bg-primary text-primary-foreground"
                  )}
                >
                  {selected && <Check className="h-3 w-3" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{doc.title}</span>
                  {doc.totalPages != null && (
                    <span className="text-[11px] text-muted-foreground">
                      {doc.totalPages} page{doc.totalPages === 1 ? "" : "s"}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {ready.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">No indexed documents yet.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Render an answer's text, turning the model's `- ` lines into a real list.
 * Parsing lives in `parseAnswerBlocks` so it can be tested without a DOM.
 */
function AnswerBody({ text }: { text: string }) {
  const blocks = parseAnswerBlocks(text);
  if (blocks.length === 0) return null;

  return (
    <div className="space-y-2 text-sm text-card-foreground">
      {blocks.map((block, i) =>
        block.type === "ul" ? (
          <ul key={i} className="list-disc space-y-1 pl-5">
            {block.items.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={i}>{block.text}</p>
        )
      )}
    </div>
  );
}

function SavedQuestionsList({
  saved,
  activeId,
  loading,
  onSelect,
  onDelete,
}: {
  saved: SavedItem[];
  activeId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (saved.length === 0) {
    return (
      <p className="px-2 py-4 text-xs text-muted-foreground">
        Your past questions will appear here.
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {saved.map((s) => {
        const active = activeId === s.id;
        return (
        <div
          key={s.id}
          onClick={() => !loading && onSelect(s.id)}
          className={cn(
            "group flex cursor-pointer items-start justify-between gap-2 rounded-lg border px-3 py-2.5 transition-colors",
            loading && "pointer-events-none opacity-60",
            active
              ? // Same tone as the question bubble in the transcript — the rail
                // is pointing at "the thing shown in dark blue on the right",
                // so it uses that blue rather than `accent`, which this theme
                // maps to green and reads as an unrelated status color here.
                "border-transparent bg-primary shadow-sm"
              : "border-transparent bg-muted/40 hover:border-border hover:bg-muted/70"
          )}
        >
          <div className="min-w-0">
            {/* Up to three lines of the real question — one truncated line was
                rarely enough to tell two questions apart. The date sits below
                and is not part of the clamp. */}
            <div
              className={cn(
                "line-clamp-3 text-sm break-words",
                active ? "text-primary-foreground" : "text-foreground"
              )}
            >
              {s.question?.trim() || s.title}
            </div>
            <div
              className={cn(
                "mt-0.5 text-[11px]",
                active ? "text-primary-foreground/70" : "text-muted-foreground"
              )}
            >
              {relativeTime(s.createdAt)}
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(s.id);
            }}
            className={cn(
              "shrink-0 p-1 transition-opacity",
              active
                ? "text-primary-foreground/70 hover:text-primary-foreground"
                : "text-muted-foreground hover:text-destructive md:opacity-0 md:group-hover:opacity-100"
            )}
            title="Delete"
            aria-label={`Delete question: ${s.question?.trim() || s.title}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        );
      })}
    </div>
  );
}

function SavedQuestionsPanel({
  saved,
  activeId,
  loading,
  onNewQuestion,
  onSelect,
  onDelete,
  onClose,
  className,
}: {
  saved: SavedItem[];
  activeId: string | null;
  loading: boolean;
  onNewQuestion: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onClose?: () => void;
  className?: string;
}) {
  return (
    <Card
      className={cn(
        "flex flex-col border border-border bg-card shadow-sm min-h-0",
        className
      )}
    >
      <div className="shrink-0 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" className="flex-1 gap-1.5" onClick={onNewQuestion}>
            <Plus className="w-4 h-4" />
            New topic
          </Button>
          {onClose && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={onClose}
              aria-label="Close question history"
            >
              <X className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        <SavedQuestionsList
          saved={saved}
          activeId={activeId}
          loading={loading}
          onSelect={onSelect}
          onDelete={onDelete}
        />
      </div>
    </Card>
  );
}

export default function PoliciesClient({ role }: { role: Role }) {
  const canManage = canManagePolicies({ id: "", role });
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<ChatEntry[]>([]);
  // A question is in flight — from the moment it's asked until its answer has
  // finished typing out — whenever this is set. `loading` below is derived
  // from it rather than tracked separately, since the request can finish well
  // before the typewriter catches up and the UI should stay busy for the
  // whole visible turn, not just the network part of it.
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  // Prose streamed in for the in-flight turn. Cumulative, not incremental —
  // each SSE "delta" event carries the full safe-to-show answer so far, so
  // this is just replaced, never appended to. Once the turn resolves this is
  // set to the final answer text so the typewriter has a target to finish
  // revealing.
  const [streamingAnswer, setStreamingAnswer] = useState<string | null>(null);
  // The resolved turn, held back from `history` until the typewriter has
  // fully revealed its answer — see the commit effect below. Keeps the
  // transition from "still typing" to "part of the conversation" from
  // jump-cutting.
  const [pendingFinal, setPendingFinal] = useState<{ entry: ChatEntry; title: string } | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const loading = pendingQuestion !== null;

  const [saved, setSaved] = useState<SavedItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const [documents, setDocuments] = useState<PolicyDocument[]>([]);
  // False until the first /api/policies/documents response lands. Distinguishes
  // "still loading" from "confirmed empty" so the resting hero doesn't flash
  // the no-documents message and disabled scope picker while the request is
  // still in flight.
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [documentScope, setDocumentScope] = useState<DocumentScope>(null);

  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Answer text as revealed to the reader so far — lags `streamingAnswer` on
  // purpose, see useTypewriter. Nothing has streamed yet while this is "".
  const displayedAnswer = useTypewriter(streamingAnswer ?? "", ANSWER_TYPE_INTERVAL_MS);
  // "Searching library to answer …" only exists before the first answer token
  // shows up — once streamingAnswer is set, its target collapses to "" and
  // the placeholder gets out of the way of the real answer bubble.
  const searchingMessage = pendingQuestion
    ? `Searching library to answer "${
        pendingQuestion.length > SEARCHING_QUESTION_PREVIEW_CHARS
          ? `${pendingQuestion.slice(0, SEARCHING_QUESTION_PREVIEW_CHARS)}…`
          : pendingQuestion
      }"…`
    : "";
  const displayedSearching = useTypewriter(
    streamingAnswer ? "" : searchingMessage,
    SEARCHING_TYPE_INTERVAL_MS
  );
  // The pulsing mark below the bubble is a "still working" signal for the
  // gap after the searching line finishes typing and before the first answer
  // token arrives — it has nothing to add while the line is still being
  // typed out, so it waits for the reveal to catch all the way up first.
  const searchingTypewriterDone =
    displayedSearching.length > 0 && displayedSearching === searchingMessage;

  const loadDocuments = useCallback(async () => {
    try {
      const res = await fetch(`${prefix}/api/policies/documents`);
      if (!res.ok) return;
      const data = await res.json();
      setDocuments(data.documents ?? []);
    } catch {
      // A failed refresh just leaves the previous list on screen.
    } finally {
      setDocumentsLoaded(true);
    }
  }, [prefix]);

  useEffect(() => {
    loadDocuments();
    fetch(`${prefix}/api/policies/history`)
      .then((r) => r.json())
      .then((d) => setSaved(d.items ?? []))
      .catch(() => {});
  }, [loadDocuments, prefix]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history, pendingQuestion, streamingAnswer]);

  useEffect(() => {
    if (!historyOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [historyOpen]);

  const readyCount = documents.filter((d) => d.status === "READY").length;

  function newQuestion() {
    setHistory([]);
    setActiveId(null);
    setError(null);
    setPendingQuestion(null);
    setStreamingAnswer(null);
    setPendingFinal(null);
    inputRef.current?.focus();
  }

  async function selectSaved(id: string) {
    if (loading) return;
    setError(null);
    setActiveId(id);
    // Picking a question closes the drawer on both breakpoints — you asked
    // for it to open, it did its job, and the answer you came back for gets
    // the full column to render in. Drop this line to make the desktop
    // drawer stay up while you browse several.
    setHistoryOpen(false);
    const res = await fetch(`${prefix}/api/policies/history/${id}`);
    if (!res.ok) {
      setError("Couldn't load that question.");
      return;
    }
    const { item } = await res.json();
    setHistory([{ id: item.id, question: item.question, result: item.result }]);
  }

  async function deleteSaved(id: string) {
    setSaved((prev) => prev.filter((s) => s.id !== id));
    if (activeId === id) newQuestion();
    await fetch(`${prefix}/api/policies/history/${id}`, { method: "DELETE" }).catch(() => {});
  }

  /**
   * Resolves the in-flight turn — but doesn't add it to `history` yet. It
   * waits in `pendingFinal` until the typewriter has finished revealing its
   * answer (see the commit effect below), so the bubble never jump-cuts from
   * a partially-typed answer straight to the full one.
   */
  function finishTurn(q: string, data: Answer & { id: string | null; title: string }) {
    const { id, title, ...result } = data;
    // The typewriter's target — the only text it ever sees for the
    // non-streaming fallback path, and the authoritative final text
    // (superseding whatever partial prose it was mid-revealing) otherwise.
    setStreamingAnswer(result.answer);
    setPendingFinal({ entry: { id, question: q, result }, title });
  }

  /**
   * Reads the answer as it streams in (see /api/policies/ask's SSE branch).
   * Each "delta" event carries the full safe-to-show prose so far, which just
   * replaces `streamingAnswer` — citations only arrive on the final "done"
   * event, once the model has actually finished. Unlike the help panel, an
   * "error" here doesn't become a chat turn — it surfaces the same way a
   * failed fetch always has on this page, as the banner below the transcript.
   */
  async function readPolicyStream(q: string, body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let settled = false;

    while (!settled) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const raw of events) {
        let eventName = "message";
        let dataStr = "";
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(dataStr);
        } catch {
          continue;
        }
        if (eventName === "delta") {
          setStreamingAnswer(typeof data.answer === "string" ? data.answer : "");
        } else if (eventName === "done") {
          settled = true;
          finishTurn(q, data as unknown as Answer & { id: string | null; title: string });
        } else if (eventName === "error") {
          settled = true;
          setError(typeof data.error === "string" ? data.error : "Request failed. Please try again.");
          setPendingQuestion(null);
          setStreamingAnswer(null);
        }
      }
    }
    if (!settled) {
      setError("Request failed. Please try again.");
      setPendingQuestion(null);
      setStreamingAnswer(null);
    }
  }

  async function submitQuestion() {
    const q = question.trim();
    if (!q || loading) return;

    setQuestion("");
    setPendingQuestion(q);
    setStreamingAnswer(null);
    setPendingFinal(null);
    setError(null);

    const payload: { question: string; documentIds?: string[] } = { question: q };
    if (documentScope && documentScope.length > 0) {
      payload.documentIds = documentScope;
    }

    try {
      const res = await fetch(`${prefix}/api/policies/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(payload),
      });

      // A non-streaming response covers a 4xx/5xx before generation starts,
      // and is also the fallback shape if something between here and the
      // server strips the Accept header and answers with plain JSON anyway.
      if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        await readPolicyStream(q, res.body);
        return;
      }

      const data = await res.json();
      if (!res.ok) {
        setError(data?.error ?? "Request failed. Please try again.");
        setPendingQuestion(null);
        return;
      }
      finishTurn(q, data as Answer & { id: string | null; title: string });
    } catch {
      setError("Request failed. Please try again.");
      setPendingQuestion(null);
    }
    // No `finally` clearing pendingQuestion on the success path — that
    // happens once the typewriter finishes revealing the resolved answer, in
    // the commit effect just below.
  }

  /**
   * Commits `pendingFinal` into `history` once the typewriter has caught all
   * the way up to its answer — i.e. the bubble the user has been reading
   * finishes exactly where the permanent turn picks up, with no visible jump.
   */
  useEffect(() => {
    if (!pendingFinal) return;
    if (displayedAnswer.length < pendingFinal.entry.result.answer.length) return;
    const { entry, title } = pendingFinal;
    setHistory((prev) => [...prev, entry]);
    setActiveId(entry.id);
    if (entry.id) {
      setSaved((prev) => [
        { id: entry.id as string, title, createdAt: new Date().toISOString() },
        ...prev,
      ]);
    }
    setPendingQuestion(null);
    setStreamingAnswer(null);
    setPendingFinal(null);
  }, [pendingFinal, displayedAnswer]);

  function handleNewQuestion() {
    newQuestion();
    setHistoryOpen(false);
  }

  // Nothing asked yet: the page is the question box. Once a question is in
  // flight or answered it switches to the header + transcript + composer
  // layout, the same resting/conversation split the help panel uses.
  const resting = history.length === 0 && !pendingQuestion;
  // There is something to open. `historyOpen` is one switch for both
  // breakpoints now — the inset drawer on desktop and the overlay drawer on
  // mobile — and it starts closed and is never persisted, so every visit
  // begins with the full reading column.
  const hasHistory = saved.length > 0;
  // The desktop drawer also stays shut while the source viewer is open. The
  // viewer takes 600px from the right, and the two together squeezed the
  // answer to nothing — the same hide the always-on rail did, kept. It is a
  // suppression, not a state change: `historyOpen` survives, so the drawer
  // comes back on its own when the viewer closes.
  const insetDrawerOpen = historyOpen && hasHistory && !viewer;

  const historyButton = hasHistory ? (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="shrink-0"
      onClick={() => setHistoryOpen((v) => !v)}
      aria-label={historyOpen ? "Close question history" : "Open question history"}
      aria-expanded={historyOpen}
    >
      <History className="w-4 h-4" />
    </Button>
  ) : null;

  // Pill composer, the same shape as the help panel's: a bordered rounded card
  // holding the input and a circular accent submit button, with the scope
  // picker sitting under it because "Search in" qualifies the question you are
  // about to ask rather than the page as a whole.
  const composer = (
    <div className="space-y-2">
      <form
        className="flex items-center gap-2 rounded-2xl border border-border bg-card p-2 pl-4 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          submitQuestion();
        }}
      >
        <input
          ref={inputRef}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={resting ? "Ask about your policies" : "Ask a follow-up…"}
          maxLength={400}
          disabled={loading}
          aria-label="Ask about documents in library"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={loading || !question.trim()}
          aria-label="Ask"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-600 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {loading ? (
            <Loader2 className="size-4 animate-spin" strokeWidth={2} />
          ) : (
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          )}
        </button>
      </form>
      <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
        <span className="shrink-0 text-xs text-muted-foreground">Search in</span>
        <DocumentScopePicker
          documents={documents}
          scope={documentScope}
          onChange={setDocumentScope}
          disabled={loading}
        />
      </div>
    </div>
  );

  return (
    <div
      className={cn(
        "flex h-[calc(100dvh-3.5rem)] md:h-[100dvh] flex-col md:flex-row p-0 md:p-5 overflow-hidden transition-[margin]",
        viewer && "md:mr-[600px]"
      )}
    >
      {/* Mobile history drawer. Still an overlay here — there is no room to
          inset anything on a phone — but it shares `historyOpen` with the
          desktop drawer below, so one button drives both. */}
      {historyOpen && hasHistory && (
        <>
          <button
            type="button"
            className="fixed inset-0 z-50 bg-black/50 md:hidden"
            aria-label="Close question history"
            onClick={() => setHistoryOpen(false)}
          />
          <SavedQuestionsPanel
            className="fixed inset-y-0 left-0 z-50 w-[min(100%,18rem)] md:hidden shadow-xl"
            saved={saved}
            activeId={activeId}
            loading={loading}
            onNewQuestion={handleNewQuestion}
            onSelect={selectSaved}
            onDelete={deleteSaved}
            onClose={() => setHistoryOpen(false)}
          />
        </>
      )}

      {/* Chat panel. Capped at max-w-5xl — the same measure the agenda editor
          uses (`meeting-builder-client.tsx`) — so the reading column stays a
          column instead of stretching the header, composer and transcript
          across a 2560px display.
          It is centered unconditionally and the saved-questions drawer lives
          INSIDE it (below), which is what finally settles the tug-of-war the
          old layout had: with the list as a flex sibling, `mx-auto` centered
          the column in the leftover space and opened a gap between the list
          and the answers it points at, while dropping `mx-auto` closed that
          gap but pinned the pair to the left edge. Nothing outside this card
          depends on the drawer any more, so the card holds its place at every
          window width whether the drawer is open, closed, or mid-slide. */}
      <div
        className={cn(
          "mx-auto flex min-h-0 w-full min-w-0 max-w-5xl flex-1 flex-col overflow-hidden md:rounded-xl border-0 md:border border-border bg-card md:shadow-sm",
          // Resting, the card holds only a heading, four pills and the
          // composer — stretched to the full window it was mostly empty. Half
          // the viewport is enough to sit the hero in, and the floor keeps it
          // from clipping on a short laptop screen. Once there is a transcript
          // to read, the card takes the whole height back.
          resting
            ? "self-stretch md:h-[50dvh] md:min-h-[22rem] md:self-center"
            : "self-stretch"
        )}
      >
        <div className="flex min-h-0 flex-1">
          {/* Desktop saved-questions drawer, inset into the card's left edge.
              Animating `width` rather than sliding a positioned panel keeps
              the transcript reflowing with it instead of being covered; the
              fixed-width inner wrapper is what stops the list itself
              re-wrapping while the track collapses around it. */}
          {hasHistory && (
            <div
              className={cn(
                "hidden shrink-0 overflow-hidden transition-[width] duration-300 ease-out motion-reduce:transition-none md:block",
                insetDrawerOpen ? "w-64 border-r border-border" : "w-0"
              )}
              aria-hidden={!insetDrawerOpen}
            >
              <SavedQuestionsPanel
                className="h-full w-64 rounded-none border-0 bg-transparent shadow-none"
                saved={saved}
                activeId={activeId}
                loading={loading}
                onNewQuestion={handleNewQuestion}
                onSelect={selectSaved}
                onDelete={deleteSaved}
                onClose={() => setHistoryOpen(false)}
              />
            </div>
          )}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {resting ? (
              /* Resting hero. The old layout kept a permanent composer in the
                 header so the primary action sat where the eye lands; the hero
                 does that job better by making the question box the whole page,
                 which is what frees the composer to move to the foot of the
                 transcript once there is a conversation to read. */
              <div className="flex min-h-0 flex-1 flex-col justify-center gap-5 px-5 py-8 md:px-10">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Library
                    </p>
                    <h1 className="font-display text-[31px] leading-[1.08] font-extrabold tracking-tight text-foreground">
                      What do your
                      <br />
                      policies say?
                    </h1>
                  </div>
                  {/* Trailing, not leading: nothing sits in front of the title.
                      items-start keeps it level with the "Library" label rather
                      than floating beside the middle of the headline. */}
                  {historyButton}
                </div>

                {!documentsLoaded ? (
                  // Still waiting on the first document-list response — show
                  // neither the starter pills (which claim documents to search)
                  // nor the empty-state copy (which claims there are none).
                  // Either would be a false claim for however long this takes.
                  <ul className="flex flex-wrap gap-2" aria-hidden>
                    {STARTER_QUESTIONS.map((q) => (
                      <li
                        key={q}
                        className="h-[30px] w-40 animate-pulse rounded-full bg-muted"
                      />
                    ))}
                  </ul>
                ) : readyCount > 0 ? (
                  <ul className="flex flex-wrap gap-2">
                    {STARTER_QUESTIONS.map((q) => (
                      <li key={q}>
                        <button
                          type="button"
                          onClick={() => {
                            setQuestion(q);
                            inputRef.current?.focus();
                          }}
                          className="rounded-full border border-border bg-muted px-3 py-1.5 text-left text-xs font-semibold text-foreground transition-colors hover:bg-muted/70"
                        >
                          {q}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {canManage ? (
                      <>
                        Nothing to search yet — add a policy manual under{" "}
                        <Link
                          href={`${prefix}/admin/settings/policies`}
                          className="underline underline-offset-2 hover:text-foreground"
                        >
                          Settings → Library
                        </Link>
                        .
                      </>
                    ) : (
                      "No policy documents have been uploaded yet. Ask a district administrator to add them."
                    )}
                  </p>
                )}

                {composer}
              </div>
            ) : (
              <>
                <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5 md:px-6 md:py-3">
                  <h1 className="min-w-0 flex-1 truncate font-display text-[19px] font-extrabold tracking-tight text-foreground">
                    Library
                  </h1>
                  {/* Trailing, not leading: nothing sits in front of the title.
                      The h1's flex-1 pushes this and "New topic" to the right. */}
                  {historyButton}
                  {/* Always here now. It used to hide itself on desktop while the
                      rail was up, because the rail offered the same action a few
                      inches away — but the drawer that replaced the rail is shut
                      by default, so hiding this would leave no way to start a new
                      topic without first opening a list you did not want. */}
                  <button
                    type="button"
                    onClick={handleNewQuestion}
                    className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    New topic
                  </button>
                </header>

                <div className="min-h-0 flex-1 overflow-auto px-3 py-4 md:px-6 md:py-6 space-y-6 md:space-y-8">
                  {history.map((entry, idx) => (
                    <div key={entry.id ?? idx} className="space-y-3 max-w-3xl mx-auto w-full">
                      <div className="flex justify-end">
                        <div className="bg-primary text-primary-foreground rounded-2xl rounded-tr-sm px-3 py-2 md:px-4 md:py-2.5 max-w-[92%] md:max-w-2xl text-sm">
                          {entry.question}
                        </div>
                      </div>
                      <div className="flex justify-start">
                        <div className="bg-card border border-border rounded-2xl rounded-tl-sm px-3 py-2.5 md:px-4 md:py-3 max-w-[92%] md:max-w-2xl">
                          <AnswerBody text={entry.result.answer} />
                          {entry.result.citations.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-border">
                              <p className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1.5">
                                Sources
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {entry.result.citations.map((c, i) => {
                                  // The pill for the source currently open in the
                                  // viewer carries the same active treatment the help
                                  // panel gives an expanded citation, so the drawer on
                                  // the right is traceable to the chip that opened it.
                                  const isOpen =
                                    viewer?.documentId === c.documentId &&
                                    viewer?.page === c.pageNumber;
                                  return (
                                    <button
                                      key={`${c.documentId}-${c.pageNumber}-${i}`}
                                      onClick={() =>
                                        setViewer({
                                          documentId: c.documentId,
                                          title: c.documentTitle,
                                          page: c.pageNumber,
                                        })
                                      }
                                      title={c.excerpt}
                                      aria-pressed={isOpen}
                                      className={cn(
                                        "rounded-full border border-border bg-muted px-3 py-1.5 text-left text-xs font-semibold transition-colors hover:bg-muted/70",
                                        // The tint pairing the rest of the app uses
                                        // for an "on" chip. Plain `bg-accent` is
                                        // the solid brand green and reads as a
                                        // primary button, which a source chip is
                                        // not.
                                        isOpen &&
                                          "border-accent-200 bg-accent-100 text-accent-600"
                                      )}
                                    >
                                      {citationLabel(c)}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                          {/* Below the sources: provenance about the run sits under
                              provenance about the content. */}
                          <AiRunMeta meta={entry.result.meta} className="mt-2.5" />
                        </div>
                      </div>
                    </div>
                  ))}

                  {pendingQuestion && (
                    <div className="space-y-3 max-w-3xl mx-auto w-full">
                      <div className="flex justify-end">
                        <div className="bg-primary text-primary-foreground rounded-2xl rounded-tr-sm px-3 py-2 md:px-4 md:py-2.5 max-w-[92%] md:max-w-2xl text-sm">
                          {pendingQuestion}
                        </div>
                      </div>
                      <div className="flex justify-start">
                        {streamingAnswer ? (
                          <div className="bg-card border border-border rounded-2xl rounded-tl-sm px-3 py-2.5 md:px-4 md:py-3 max-w-[92%] md:max-w-2xl">
                            <AnswerBody text={displayedAnswer} />
                          </div>
                        ) : (
                          <div className="flex flex-col items-start gap-2">
                            <div className="bg-muted text-muted-foreground rounded-2xl rounded-tl-sm px-4 py-3 text-sm max-w-[92%] md:max-w-2xl">
                              <p>{displayedSearching}</p>
                            </div>
                            {/* The typewriter finishes revealing this line well before the
                                first answer token arrives, so without something still moving
                                the wait reads as stalled from there on. The mark only starts
                                pulsing once the line is fully typed out — belated motion below
                                a bubble still mid-typewriter would read as two things happening
                                at once — and it's gone the instant streamingAnswer is set, above. */}
                            {searchingTypewriterDone && (
                              <BoardDriveLoader size={24} className="ml-1" />
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="max-w-3xl mx-auto rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                    >
                      {error}
                    </div>
                  )}

                  <div ref={bottomRef} />
                </div>

                {/* Held to the transcript's measure so the composer reads as the
                    foot of the conversation column rather than a full-width bar
                    under a narrower one. */}
                <div className="shrink-0 border-t border-border px-3 py-3 md:px-6 md:py-4">
                  <div className="mx-auto w-full max-w-3xl">{composer}</div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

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
