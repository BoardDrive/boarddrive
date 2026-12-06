"use client";

import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DICTATION_WORD_PRESETS } from "@/lib/constants";
import { countWords } from "@/lib/speech/spoken-text";
import { useAsyncAction } from "@/lib/use-async-action";
import type { EditorDictation } from "@/components/use-editor-dictation";

/**
 * "Condense with AI" under a field someone has just dictated into.
 *
 * Offered once per finished session, and only when the dictation is longer
 * than the smallest target — condensing 40 words "to 100" means nothing. The
 * dictated text goes to the host's `condense` only on a click here; until
 * then dictation has sent nothing anywhere. The result replaces exactly the
 * words that were dictated (the range tiptap-dictation.ts kept mapped), not
 * the whole field, and one Undo puts them back.
 */

type Status =
  | { kind: "working"; target: number }
  | { kind: "done" }
  | { kind: "error"; message: string }
  | { kind: "dismissed" };

export interface CondenseDictation {
  visible: boolean;
  row: React.ReactNode;
}

export function useCondenseDictation(
  editor: Editor | null,
  dict: EditorDictation,
  condense: ((text: string, targetWords: number) => Promise<string>) | undefined
): CondenseDictation {
  // Keyed to the session it is about: a new session starts a fresh offer.
  const [state, setState] = useState<{ session: number; status: Status } | null>(null);
  const status = state?.session === dict.finishedCount ? state.status : null;
  const session = dict.finishedCount;
  const set = (s: Status) => setState({ session, status: s });

  const { pending, run } = useAsyncAction(async (target: number) => {
    if (!editor || !condense) return;
    const source = dict.lastSession();
    if (!source) return;
    set({ kind: "working", target });
    try {
      const html = await condense(source.text, target);
      // Re-read the range: the user may have kept typing while this ran.
      const range = dict.lastSession();
      if (!range || editor.isDestroyed) {
        set({ kind: "error", message: "The dictated text changed while that ran. Try again." });
        return;
      }
      editor.chain().focus().insertContentAt({ from: range.from, to: range.to }, html).run();
      set({ kind: "done" });
    } catch (err) {
      set({
        kind: "error",
        message: err instanceof Error ? err.message : "Couldn't condense that.",
      });
    }
  });

  const last = condense && dict.finishedCount > 0 ? dict.lastSession() : null;
  const words = last ? countWords(last.text) : 0;
  const presets = DICTATION_WORD_PRESETS.filter((p) => p < words);

  const visible =
    Boolean(editor && condense) &&
    dict.phase === "idle" &&
    status?.kind !== "dismissed" &&
    (status !== null || presets.length > 0);

  if (!visible || !editor || !condense) return { visible: false, row: null };

  const undo = () => {
    editor.chain().focus().undo().run();
    setState(null);
  };

  const row = (
    <div
      className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
      style={{ borderTop: "1px solid var(--border)", background: "var(--surface-container-low, #f7f9fb)" }}
    >
      <Sparkles className="w-4 h-4 shrink-0" style={{ color: "var(--primary-600, #2563eb)" }} aria-hidden="true" />
      {status?.kind === "done" ? (
        <>
          <span style={{ color: "var(--text)" }}>Condensed what you dictated.</span>
          <Button type="button" size="sm" variant="outline" onMouseDown={(e) => e.preventDefault()} onClick={undo}>
            Undo
          </Button>
        </>
      ) : (
        <>
          <span style={{ color: "var(--text)" }} title="Sends the words you dictated to the AI model">
            Condense {words.toLocaleString()} dictated words to
          </span>
          {presets.map((p) => (
            <Button
              key={p}
              type="button"
              size="sm"
              variant="outline"
              loading={pending && status?.kind === "working" && status.target === p}
              disabled={pending}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void run(p)}
            >
              {p} words
            </Button>
          ))}
          {status?.kind === "error" && (
            <span role="alert" style={{ color: "var(--danger, #dc2626)" }}>
              {status.message}
            </span>
          )}
        </>
      )}
      <button
        type="button"
        title="Dismiss"
        aria-label="Dismiss"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => set({ kind: "dismissed" })}
        disabled={pending}
        className="ml-auto rounded-lg p-1 transition-colors hover:bg-black/[0.06]"
        style={{ color: "var(--text-muted)" }}
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );

  return { visible: true, row };
}
