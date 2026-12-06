/**
 * Where a dictation session is writing in a TipTap document, and the grey
 * not-yet-settled words shown at that point.
 *
 * The session's range lives in plugin state so it is mapped through every
 * transaction — the user can keep typing or clicking while the microphone is
 * open, and the next settled chunk still lands right after the last one rather
 * than at a position that has since moved.
 *
 *  - `start` maps with assoc -1 (stays before text inserted exactly there), and
 *    `end` with assoc 1 (moves past it), so text inserted at `end` grows the
 *    range. The range is what "Condense" later replaces.
 *  - The interim tail is a widget decoration, never document content: it is
 *    never saved, never autosaved, and never undoable, because the engine is
 *    still allowed to change its mind about it.
 */
import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

interface DictationState {
  start: number | null;
  end: number | null;
  interim: string;
  /** Highlight the session's words while the microphone is open. */
  live: boolean;
}

type DictationMeta =
  | { type: "begin"; pos: number }
  | { type: "interim"; text: string }
  | { type: "live"; live: boolean }
  | { type: "clear" };

const EMPTY: DictationState = { start: null, end: null, interim: "", live: false };

export const dictationKey = new PluginKey<DictationState>("dictation");

export const DictationExtension = Extension.create({
  name: "dictation",

  addProseMirrorPlugins() {
    return [
      new Plugin<DictationState>({
        key: dictationKey,
        state: {
          init: () => EMPTY,
          apply(tr, prev) {
            const meta = tr.getMeta(dictationKey) as DictationMeta | undefined;
            let next = prev;
            if (tr.docChanged && prev.start !== null && prev.end !== null) {
              const start = tr.mapping.map(prev.start, -1);
              const end = tr.mapping.map(prev.end, 1);
              next = { ...prev, start, end: Math.max(start, end) };
            }
            if (!meta) return next;
            switch (meta.type) {
              case "begin":
                return { start: meta.pos, end: meta.pos, interim: "", live: true };
              case "interim":
                return { ...next, interim: meta.text };
              case "live":
                return { ...next, live: meta.live, interim: meta.live ? next.interim : "" };
              case "clear":
                return EMPTY;
            }
          },
        },
        props: {
          decorations(state) {
            const s = dictationKey.getState(state);
            if (!s || s.start === null || s.end === null) return null;
            const decorations: Decoration[] = [];
            if (s.live && s.end > s.start) {
              decorations.push(
                Decoration.inline(s.start, s.end, { class: "bd-dictation-live" })
              );
            }
            if (s.interim) {
              const text = s.interim;
              decorations.push(
                Decoration.widget(
                  s.end,
                  () => {
                    const span = document.createElement("span");
                    span.className = "bd-dictation-interim";
                    span.textContent = text;
                    return span;
                  },
                  // Re-created when the text changes; `side: 1` keeps the
                  // caret (which sits at `end`) before the grey words.
                  { side: 1, key: `interim:${text}` }
                )
              );
            }
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

function dispatchMeta(editor: Editor, meta: DictationMeta) {
  if (editor.isDestroyed) return;
  const tr = editor.state.tr.setMeta(dictationKey, meta).setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

export function beginDictationRange(editor: Editor, pos: number) {
  dispatchMeta(editor, { type: "begin", pos });
}

export function setDictationInterim(editor: Editor, text: string) {
  const current = dictationKey.getState(editor.state);
  if (current?.interim === text) return;
  dispatchMeta(editor, { type: "interim", text });
}

export function setDictationLive(editor: Editor, live: boolean) {
  dispatchMeta(editor, { type: "live", live });
}

export function clearDictationRange(editor: Editor) {
  dispatchMeta(editor, { type: "clear" });
}

/** Type settled words at the end of the session's range. */
export function insertDictatedText(editor: Editor, text: string) {
  if (editor.isDestroyed || !text) return;
  const s = dictationKey.getState(editor.state);
  if (!s || s.end === null) return;
  const tr = editor.state.tr.insertText(text, s.end);
  if (editor.isFocused) tr.scrollIntoView();
  editor.view.dispatch(tr);
}

export function getDictationRange(editor: Editor): { from: number; to: number } | null {
  if (editor.isDestroyed) return null;
  const s = dictationKey.getState(editor.state);
  if (!s || s.start === null || s.end === null || s.end <= s.start) return null;
  return { from: s.start, to: s.end };
}
