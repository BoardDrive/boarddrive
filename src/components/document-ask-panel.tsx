"use client";

/**
 * "Ask this document" (beta) — the Ask tab of the file viewer's side panel.
 *
 * Questions go to POST /api/attachments/[id]/ask, which answers from this one
 * file's pages and cites them; each cited page is a button that moves the PDF
 * there. The conversation lives in this component only: nothing is saved, and
 * it ends when the viewer moves to another file or closes. The host keeps this
 * mounted while the Summary tab is showing, so switching tabs keeps it.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import { useAsyncAction } from "@/lib/use-async-action";
import { cn } from "@/lib/utils";

/** What the status check said when the viewer opened the file. */
export type AskAvailability = "available" | "no-consent";

interface Turn {
  role: "user" | "assistant";
  content: string;
  /** Pages the answer cites. */
  pages?: number[];
  /** Pages were matched by keywords because the page finder was unavailable. */
  byKeywords?: boolean;
  /** The file's saved summary, shown in place of an answer — no model call. */
  fromSummary?: boolean;
  /** Still typing out; its page buttons and notes wait until it finishes. */
  typing?: boolean;
}

type PageInfo =
  | { state: "loading" }
  | { state: "ready"; totalPages: number; readablePages: number; truncated: boolean }
  | { state: "no-text" }
  | { state: "error" };

const SUMMARIZE_SUGGESTION = "Summarize this document in a few sentences.";
const SUGGESTIONS = [
  SUMMARIZE_SUGGESTION,
  "What is the board being asked to approve?",
  "What does this cost, and who pays?",
  "What are the key dates or deadlines?",
];

const MAX_QUESTION_CHARS = 1000;

export default function DocumentAskPanel({
  prefix,
  attachmentId,
  availability,
  onJumpToPage,
  summaryText,
}: {
  prefix: string;
  attachmentId: string;
  availability: AskAvailability;
  /** Present only when the open document can be moved to a page (a PDF). */
  onJumpToPage?: (page: number) => void;
  /**
   * The file's saved summary, when it has one. The "summarize" suggestion
   * then types it into the conversation instead of asking the model for a
   * second one.
   */
  summaryText?: string | null;
}) {
  const [pageInfo, setPageInfo] = useState<PageInfo>({ state: "loading" });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [activePage, setActivePage] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const base = `${prefix}/api/attachments/${attachmentId}/ask`;

  // The file read happens here, on the tab's first open, not when the viewer
  // opens: most files are never asked about.
  useEffect(() => {
    if (availability !== "available") return;
    let cancelled = false;
    fetch(`${base}/status?pages=1`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { status?: string; reason?: string; totalPages?: number; readablePages?: number; truncated?: boolean }) => {
        if (cancelled) return;
        if (data.status === "unavailable" && data.reason === "no-text") setPageInfo({ state: "no-text" });
        else if (data.status === "available")
          setPageInfo({
            state: "ready",
            totalPages: data.totalPages ?? 0,
            readablePages: data.readablePages ?? 0,
            truncated: !!data.truncated,
          });
        else setPageInfo({ state: "error" });
      })
      .catch(() => !cancelled && setPageInfo({ state: "error" }));
    return () => {
      cancelled = true;
    };
  }, [base, availability]);

  // Keep the newest turn in view (TypewriterText also follows its own text).
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const ask = useAsyncAction(
    async (question: string, history: Turn[]) => {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          history: history.map((t) => ({ role: t.role, content: t.content })),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { answer?: string; pages?: number[]; byKeywords?: boolean; error?: string; reason?: string }
        | null;
      if (!res.ok || !data?.answer) {
        if (data?.reason === "no-text") setPageInfo({ state: "no-text" });
        throw new Error(data?.error || "Couldn't answer that just now. Try again.");
      }
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.answer!,
          pages: data.pages ?? [],
          byKeywords: !!data.byKeywords,
          typing: true,
        },
      ]);
    },
    { fallbackMessage: "Couldn't answer that just now. Try again." },
  );

  function send(text: string) {
    const question = text.trim().slice(0, MAX_QUESTION_CHARS);
    if (!question || ask.pending) return;
    const history = turns;
    setTurns([...history, { role: "user", content: question }]);
    setInput("");
    void ask.run(question, history);
  }

  function showSummary(question: string) {
    if (!summaryText || ask.pending) return;
    setTurns([
      ...turns,
      { role: "user", content: question },
      { role: "assistant", content: summaryText, fromSummary: true, typing: true },
    ]);
  }

  function finishTyping(index: number) {
    setTurns((prev) => prev.map((t, i) => (i === index && t.typing ? { ...t, typing: false } : t)));
  }

  function scrollToEnd() {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  function retry() {
    const last = turns.at(-1);
    if (!last || last.role !== "user" || ask.pending) return;
    ask.clearError();
    void ask.run(last.content, turns.slice(0, -1));
  }

  function jump(page: number) {
    setActivePage(page);
    onJumpToPage?.(page);
  }

  if (availability === "no-consent") {
    return (
      <Notice title="This file wasn't shared with AI">
        Whoever uploaded it chose not to let AI read it, so it can&apos;t be asked about. You can
        still read and download it.
      </Notice>
    );
  }
  if (pageInfo.state === "no-text") {
    return (
      <Notice title="This file has no readable text">
        It looks like a scan. Questions work on PDFs that have a text layer.
      </Notice>
    );
  }

  const empty = turns.length === 0;

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4" aria-live="polite">
        {empty ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <h4 className="text-base font-semibold" style={{ color: "var(--text)" }}>
                Ask about this file
              </h4>
              <p className="text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {pageInfo.state === "ready"
                  ? `Get answers from the ${pageInfo.readablePages === 1 ? "page" : `${pageInfo.readablePages} pages`} of this file, with the page each answer comes from.`
                  : "Get answers from this file, with the page each answer comes from."}{" "}
                It won&apos;t use other files or the internet.
              </p>
              {pageInfo.state === "loading" && (
                <p className="flex items-center gap-2 text-sm" style={{ color: "var(--text-light)" }}>
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Reading the file…
                </p>
              )}
              {pageInfo.state === "ready" && pageInfo.truncated && (
                <p className="text-sm" style={{ color: "var(--text-light)" }}>
                  Only the first 100 of its {pageInfo.totalPages} pages are searched.
                </p>
              )}
              {pageInfo.state === "error" && (
                <p className="text-sm" style={{ color: "var(--text-light)" }}>
                  The file couldn&apos;t be read just now. You can still ask; it will try again.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <span
                className="text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-light)" }}
              >
                Try asking
              </span>
              {SUGGESTIONS.map((s) => {
                // The file already has a written summary: type it in rather
                // than spend a question on a second one.
                const usesSummary = s === SUMMARIZE_SUGGESTION && !!summaryText;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => (usesSummary ? showSummary(s) : send(s))}
                    className="rounded-lg px-3.5 py-2.5 text-left text-sm transition-colors cursor-pointer hover:bg-[var(--primary-50)]"
                    style={{ background: "var(--surface)", border: "1px solid var(--border-light)", color: "var(--text)" }}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-3.5">
            {turns.map((t, i) =>
              t.role === "user" ? (
                <li
                  key={i}
                  className="self-end max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap"
                  style={{ background: "var(--primary-700)", color: "white" }}
                >
                  {t.content}
                </li>
              ) : (
                <li key={i} className="flex max-w-[95%] flex-col gap-2">
                  <p className="text-sm leading-relaxed whitespace-pre-wrap" style={{ color: "var(--text)" }}>
                    {t.typing ? (
                      <TypewriterText text={t.content} onTick={scrollToEnd} onDone={() => finishTyping(i)} />
                    ) : (
                      t.content
                    )}
                  </p>
                  {!t.typing && t.fromSummary && (
                    <p className="text-xs" style={{ color: "var(--text-light)" }}>
                      From this file&apos;s saved summary. Check it against the document.
                    </p>
                  )}
                  {!t.typing && t.pages && t.pages.length > 0 && (
                    <div className="flex flex-wrap gap-1.5" aria-label="Pages cited">
                      {t.pages.map((p) =>
                        onJumpToPage ? (
                          <button
                            key={p}
                            type="button"
                            onClick={() => jump(p)}
                            aria-pressed={activePage === p}
                            aria-label={`Go to page ${p}`}
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer",
                              activePage !== p && "hover:bg-[var(--primary-100)]",
                            )}
                            style={
                              activePage === p
                                ? { background: "var(--primary-600)", color: "white", border: "1px solid var(--primary-600)" }
                                : { background: "var(--primary-50)", color: "var(--primary-700)", border: "1px solid var(--primary-200)" }
                            }
                          >
                            p. {p}
                          </button>
                        ) : (
                          <span
                            key={p}
                            className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                            style={{ background: "var(--primary-50)", color: "var(--primary-700)", border: "1px solid var(--primary-200)" }}
                          >
                            p. {p}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                  {!t.typing && t.byKeywords && (
                    <p className="text-xs" style={{ color: "var(--text-light)" }}>
                      Pages were picked by matching words, so check they answer it.
                    </p>
                  )}
                </li>
              ),
            )}
            {ask.pending && (
              <li className="flex items-center gap-2 text-sm" style={{ color: "var(--text-muted)" }} role="status">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Reading the document…
              </li>
            )}
            {ask.error && !ask.pending && (
              <li className="flex flex-wrap items-center gap-2 text-sm" role="alert" style={{ color: "var(--danger)" }}>
                <span>{ask.error}</span>
                {turns.at(-1)?.role === "user" && (
                  <button type="button" onClick={retry} className="font-medium underline cursor-pointer">
                    Try again
                  </button>
                )}
              </li>
            )}
          </ol>
        )}
      </div>

      <form
        className="flex shrink-0 flex-col gap-2 p-3"
        style={{ borderTop: "1px solid var(--border-light)" }}
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <div
          className="flex items-end gap-2 rounded-xl py-1.5 pl-3 pr-1.5 focus-within:ring-2 focus-within:ring-[var(--primary-600)]/30"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}
        >
          <label htmlFor={`ask-${attachmentId}`} className="sr-only">
            Ask about this document
          </label>
          <textarea
            id={`ask-${attachmentId}`}
            ref={inputRef}
            rows={1}
            value={input}
            maxLength={MAX_QUESTION_CHARS}
            placeholder="Ask about this document…"
            onChange={(e) => {
              setInput(e.target.value);
              // Grow with the question, up to about five lines.
              const el = e.target;
              el.style.height = "auto";
              el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            className="flex-1 resize-none bg-transparent py-1.5 text-sm outline-none"
            style={{ color: "var(--text)" }}
          />
          <button
            type="submit"
            aria-label="Send"
            disabled={!input.trim() || ask.pending}
            aria-busy={ask.pending || undefined}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
            style={
              !input.trim() || ask.pending
                ? { background: "var(--border-light)", color: "var(--text-light)" }
                : { background: "var(--primary-700)", color: "white" }
            }
          >
            {ask.pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />}
          </button>
        </div>
        <div className="flex items-start gap-3">
          <p className="flex-1 text-xs leading-snug" style={{ color: "var(--text-light)" }}>
            Answers come only from this file. Check them against the page cited. Questions aren&apos;t saved.
          </p>
          {!empty && (
            <button
              type="button"
              onClick={() => {
                setTurns([]);
                setActivePage(null);
                ask.clearError();
                inputRef.current?.focus();
              }}
              disabled={ask.pending}
              className="shrink-0 text-xs font-medium underline cursor-pointer disabled:opacity-50"
              style={{ color: "var(--text-muted)" }}
            >
              Clear
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-5">
      <div
        className="flex flex-col gap-1.5 rounded-xl p-4"
        style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
      >
        <h4 className="text-sm font-semibold" style={{ color: "var(--text)" }}>
          {title}
        </h4>
        <p className="text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {children}
        </p>
      </div>
    </div>
  );
}

/** About how long any answer takes to type out, whatever its length. */
const TYPE_FRAMES = 90;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Reveals an answer a few characters a frame, so it reads as being written
 * rather than appearing in one block. Short answers type a character a frame;
 * long ones speed up so none takes much over a second and a half. Shown whole
 * at once to anyone who has asked for reduced motion.
 *
 * Screen readers get the whole text once, from a visually hidden copy; the
 * growing text is hidden from them so a live region does not read it out
 * again on every frame.
 */
function TypewriterText({ text, onTick, onDone }: { text: string; onTick?: () => void; onDone: () => void }) {
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? text.length : 0));
  const doneRef = useRef(onDone);
  const tickRef = useRef(onTick);
  useEffect(() => {
    doneRef.current = onDone;
    tickRef.current = onTick;
  });

  useEffect(() => {
    if (shown >= text.length) {
      doneRef.current();
      return;
    }
    const step = Math.max(1, Math.ceil(text.length / TYPE_FRAMES));
    const frame = requestAnimationFrame(() => {
      setShown((n) => Math.min(text.length, n + step));
      tickRef.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, text]);

  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden>{text.slice(0, shown)}</span>
    </>
  );
}
