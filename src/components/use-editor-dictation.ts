"use client";

import { useCallback, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import { useDictation } from "@/lib/speech/use-dictation";
import {
  interimDisplay,
  nextChunk,
  sessionText,
  type InsertionContext,
} from "@/lib/speech/spoken-text";
import {
  beginDictationRange,
  dictationKey,
  getDictationRange,
  insertDictatedText,
  setDictationInterim,
  setDictationLive,
} from "@/components/tiptap-dictation";

/**
 * Dictating straight into a rich-text field.
 *
 * `useDictation` owns the engine (on-device only — see dictation.ts);
 * `tiptap-dictation.ts` owns where the words go in the document; this joins
 * the two and reduces them to one `phase` a toolbar can render.
 *
 *  - `listening` — words are arriving.
 *  - `paused`    — the browser closed the session itself after a silence. Not
 *                  an error and not the user's doing, so it gets its own state
 *                  with Resume / Done rather than silently looking idle.
 *  - `error`     — something failed; `error` says what.
 *
 * Only settled words enter the document. The tail the engine is still revising
 * is drawn as a decoration, so autosave never writes a word that is about to
 * change.
 */

export type EditorDictationPhase = "idle" | "preparing" | "listening" | "paused" | "error";

export interface EditorDictation {
  /** Render a microphone at all — false on browsers that can't dictate locally. */
  available: boolean;
  phase: EditorDictationPhase;
  error: string | null;
  start(): void;
  stop(): void;
  /** Continue a paused session in the same place. */
  resume(): void;
  /** Leave a paused session, or dismiss an error. */
  finish(): void;
  /**
   * Bumped whenever a session closes with words in the field — a host shows
   * follow-up actions (Condense) keyed on it.
   */
  finishedCount: number;
  /** The plain text dictated in the last session, and where it is. */
  lastSession(): { text: string; from: number; to: number } | null;
}

export function useEditorDictation(editor: Editor | null, enabled: boolean): EditorDictation {
  const ctxRef = useRef<InsertionContext>({ textBefore: "" });
  const insertedRef = useRef("");
  // Resume continues the previous range, so Condense later covers the whole
  // dictation rather than only what came after the pause.
  const resumingRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [finishedCount, setFinishedCount] = useState(0);

  const hasWords = useCallback(() => {
    if (!editor) return false;
    const range = getDictationRange(editor);
    return range !== null && editor.state.doc.textBetween(range.from, range.to, " ").trim() !== "";
  }, [editor]);

  const dictation = useDictation({
    enabled: enabled && editor !== null,
    // The fields render on page load; probe on the press, not then.
    probeOnEnable: false,
    onSessionStart: () => {
      if (!editor || editor.isDestroyed) return;
      const state = editor.state;
      const prior = dictationKey.getState(state);
      let pos: number;
      if (resumingRef.current && prior?.end != null) {
        pos = prior.end;
        setDictationLive(editor, true);
      } else {
        // At the caret if the user is in the field; otherwise after
        // everything already written — never at the top of a field they
        // never clicked into.
        pos = editor.isFocused ? state.selection.to : Selection.atEnd(state.doc).from;
        beginDictationRange(editor, pos);
      }
      resumingRef.current = false;
      const $pos = editor.state.doc.resolve(pos);
      ctxRef.current = {
        textBefore: $pos.parent.isTextblock
          ? $pos.parent.textBetween(0, $pos.parentOffset, " ", " ")
          : "",
      };
      insertedRef.current = "";
      // Put the caret where the words will land: it follows them as they
      // arrive (a selection at the insertion point maps past inserted text),
      // and a capped field un-collapses so they are visible.
      if (!editor.isFocused) editor.commands.focus(pos, { scrollIntoView: true });
    },
    onTranscript: ({ final, interim }) => {
      if (!editor || editor.isDestroyed) return;
      const target = sessionText(ctxRef.current, final);
      const chunk = nextChunk(insertedRef.current, target);
      if (chunk) {
        insertDictatedText(editor, chunk);
        insertedRef.current += chunk;
      }
      setDictationInterim(editor, interimDisplay(ctxRef.current, insertedRef.current, interim));
    },
    onSessionEnd: (reason) => {
      if (editor && !editor.isDestroyed) setDictationLive(editor, false);
      if (reason === "ended") {
        setPaused(true);
        return;
      }
      if (hasWords()) setFinishedCount((n) => n + 1);
    },
  });

  const start = useCallback(() => {
    setPaused(false);
    setDismissedError(null);
    dictation.start();
  }, [dictation]);

  const resume = useCallback(() => {
    resumingRef.current = true;
    start();
  }, [start]);

  const finish = useCallback(() => {
    if (paused && hasWords()) setFinishedCount((n) => n + 1);
    setPaused(false);
    setDismissedError(dictation.error);
  }, [paused, hasWords, dictation.error]);

  const lastSession = useCallback(() => {
    if (!editor) return null;
    const range = getDictationRange(editor);
    if (!range) return null;
    const text = editor.state.doc.textBetween(range.from, range.to, "\n").trim();
    return text ? { text, ...range } : null;
  }, [editor]);

  const phase: EditorDictationPhase = dictation.preparing
    ? "preparing"
    : dictation.listening
    ? "listening"
    : dictation.error && dictation.error !== dismissedError
    ? "error"
    : paused
    ? "paused"
    : "idle";

  return {
    available: dictation.available,
    phase,
    error: phase === "error" ? dictation.error : null,
    start,
    stop: dictation.stop,
    resume,
    finish,
    finishedCount,
    lastSession,
  };
}
