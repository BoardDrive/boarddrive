"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useAsyncAction } from "@/lib/use-async-action";
import { parseSseChunk, splitFences, type ReviewStep } from "./review-stream";

/**
 * /platform/review — ask about a district's database or the code. The server
 * (POST /api/platform/review) runs the read-only tool loop and streams each
 * tool call as it happens, then the answer. The conversation lives in this
 * page only; nothing is stored but the audit row per tool call.
 */

interface Status {
  enabled: boolean;
  githubConfigured: boolean;
  repo: string | null;
  model: string;
  deployedCommit: string | null;
}

interface Turn {
  role: "user" | "assistant";
  content: string;
  steps?: ReviewStep[];
}

const EXAMPLES = [
  "Which districts are behind on schema migrations, and why?",
  "Check the meetings and agenda_items tables in the newest district for missing indexes on foreign keys.",
  "What are the slowest queries in my district, and which code issues them?",
];

export default function PlatformReviewPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [live, setLive] = useState<ReviewStep[]>([]);
  const [draft, setDraft] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/platform/review")
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setStatus(await r.json());
      })
      .catch((e) => setStatusError(e instanceof Error ? e.message : "Could not load"));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns, live]);

  const ask = useAsyncAction(
    async (question: string) => {
      const history: Turn[] = [...turns, { role: "user", content: question }];
      setTurns(history);
      setDraft("");
      setLive([]);
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        await streamAnswer(history, controller);
      } catch (err) {
        setLive([]);
        if (controller.signal.aborted) {
          // Stopped on purpose: keep the question, drop the half-run answer.
          setTurns(history);
          return;
        }
        throw err;
      }
    },
    { fallbackMessage: "The review failed. Please try again." }
  );

  async function streamAnswer(history: Turn[], controller: AbortController) {
    const question = history[history.length - 1].content;
    const res = await fetch("/api/platform/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: history.map((t) => ({ role: t.role, content: t.content })),
      }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      // Put the question back so it is not lost.
      setTurns(history.slice(0, -1));
      setDraft(question);
      throw new Error(body.error ?? `The review failed (HTTP ${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const steps: ReviewStep[] = [];
    let answer: string | null = null;
    let failure: string | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = parseSseChunk(buffer);
      buffer = rest;
      for (const ev of events) {
        if (ev.event === "tool") {
          steps.push({ name: String(ev.data.name), input: String(ev.data.input ?? ""), ok: null });
        } else if (ev.event === "tool_result") {
          const open = [...steps].reverse().find((s) => s.name === ev.data.name && s.ok === null);
          if (open) open.ok = ev.data.ok === true;
        } else if (ev.event === "answer") {
          answer = String(ev.data.text ?? "");
        } else if (ev.event === "error") {
          failure = String(ev.data.error ?? "The review failed.");
        }
        setLive([...steps]);
      }
    }
    setLive([]);
    if (answer !== null) {
      setTurns([...history, { role: "assistant", content: answer, steps }]);
    } else {
      setTurns([...history]);
      throw new Error(failure ?? "The review stopped before it answered.");
    }
  }

  function submit(q?: string) {
    const question = (q ?? draft).trim();
    if (!question || ask.pending) return;
    void ask.run(question);
  }

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-6 py-6 md:py-10 flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" style={{ color: "var(--text)" }}>
            Review
          </h1>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
            Ask about a district&apos;s database or the code. It reads schema, query statistics,
            sign-in and user activity, meeting metadata and source, never agenda, minutes or
            transcript text, and it cannot change anything.
          </p>
          {status && (
            <p className="mt-2 text-xs" style={{ color: "var(--text-light)" }}>
              {status.model}
              {status.repo ? ` · ${status.repo}` : ""}
              {status.deployedCommit ? ` @ ${status.deployedCommit}` : ""}
            </p>
          )}
        </div>
        {turns.length > 0 && (
          <Button
            variant="outline"
            disabled={ask.pending}
            onClick={() => {
              setTurns([]);
              setLive([]);
            }}
          >
            New conversation
          </Button>
        )}
      </div>

      {statusError && <Notice tone="danger">Could not load the review tool: {statusError}</Notice>}
      {status && !status.enabled && (
        <Notice tone="warning">
          The review tool is off. Turn it on in{" "}
          <Link href="/platform/settings/pro" className="underline">
            Settings → AI &amp; Integrations → Review
          </Link>
          .
        </Notice>
      )}
      {status?.enabled && !status.githubConfigured && (
        <Notice tone="warning">
          No GitHub token is set, so only the database tools work. Add one in{" "}
          <Link href="/platform/settings/pro" className="underline">
            Settings → AI &amp; Integrations → Review
          </Link>
          .
        </Notice>
      )}

      <div className="flex flex-col gap-4">
        {turns.length === 0 && status?.enabled && (
          <div className="flex flex-col gap-2">
            {EXAMPLES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => submit(q)}
                className="text-left text-sm rounded-lg px-4 py-3 cursor-pointer transition-colors"
                style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text)" }}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        {turns.map((t, i) =>
          t.role === "user" ? (
            <div
              key={i}
              className="self-end max-w-[85%] rounded-xl px-4 py-3 text-sm whitespace-pre-wrap"
              style={{ background: "var(--primary-900)", color: "#fff" }}
            >
              {t.content}
            </div>
          ) : (
            <div
              key={i}
              className="rounded-xl px-4 py-3 text-sm"
              style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text)" }}
            >
              {t.steps && t.steps.length > 0 && <Steps steps={t.steps} collapsed />}
              <Answer text={t.content} />
            </div>
          )
        )}

        {ask.pending && (
          <div
            className="rounded-xl px-4 py-3 text-sm"
            style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text-muted)" }}
          >
            <Steps steps={live} />
            <p className="mt-1">{live.length === 0 ? "Thinking…" : "Working…"}</p>
          </div>
        )}
        {ask.error && <Notice tone="danger">{ask.error}</Notice>}
        <div ref={endRef} />
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          disabled={!status?.enabled}
          rows={3}
          placeholder={status?.enabled ? "Ask about a district's database or the code…" : ""}
          className="w-full rounded-lg px-3 py-2 text-sm resize-y"
          style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--text)" }}
        />
        <div className="flex justify-end gap-2">
          {ask.pending && (
            <Button type="button" variant="outline" onClick={() => abortRef.current?.abort()}>
              Stop
            </Button>
          )}
          <Button type="submit" loading={ask.pending} disabled={!status?.enabled || !draft.trim()}>
            Ask
          </Button>
        </div>
      </form>
    </div>
  );
}

function Notice({ tone, children }: { tone: "warning" | "danger"; children: React.ReactNode }) {
  const style =
    tone === "danger"
      ? { background: "var(--danger-bg, #fef2f2)", border: "1px solid var(--danger-border, #fecaca)", color: "var(--danger, #dc2626)" }
      : { background: "var(--warning-bg, #fef3c7)", border: "1px solid var(--note-line, #e0c890)", color: "var(--warning, #92400e)" };
  return (
    <div className="rounded-lg px-4 py-3 text-sm" style={style}>
      {children}
    </div>
  );
}

function Steps({ steps, collapsed = false }: { steps: ReviewStep[]; collapsed?: boolean }) {
  if (steps.length === 0) return null;
  const list = (
    <ul className="flex flex-col gap-1 font-mono text-xs" style={{ color: "var(--text-muted)" }}>
      {steps.map((s, i) => (
        <li key={i} className="truncate">
          <span aria-hidden>{s.ok === null ? "…" : s.ok ? "✓" : "✗"}</span> {s.name}
          {s.input ? ` · ${s.input}` : ""}
        </li>
      ))}
    </ul>
  );
  if (!collapsed) return list;
  return (
    <details className="mb-2">
      <summary className="cursor-pointer text-xs" style={{ color: "var(--text-light)" }}>
        {steps.length} tool call{steps.length === 1 ? "" : "s"}
      </summary>
      <div className="mt-1">{list}</div>
    </details>
  );
}

function Answer({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2">
      {splitFences(text).map((part, i) =>
        part.code ? (
          <pre
            key={i}
            className="rounded-md px-3 py-2 text-xs overflow-x-auto"
            style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
          >
            <code>{part.text}</code>
          </pre>
        ) : (
          <p key={i} className="whitespace-pre-wrap leading-relaxed">
            {part.text}
          </p>
        )
      )}
    </div>
  );
}
