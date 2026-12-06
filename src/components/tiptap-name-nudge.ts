/**
 * Dashed underline under the phrases that usually stand in for a speaker in
 * AI-drafted minutes ("a member asked", "staff responded"), and a click on one
 * selects the whole phrase so the "Replace with name" bubble opens over it.
 *
 * Decoration only: nothing here touches the document, so the underline is
 * never saved, exported or printed. It is a nudge to look, not a claim the
 * phrase is wrong — any other selection opens the same bubble.
 *
 * The phrase list arrives after mount (the minutes page fetches it), so it
 * lives in plugin state and is swapped in with `setNameNudgePhrases`.
 */
import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { buildPhraseRegex, findPhraseMatches } from "@/lib/minutes-speakers";

const NAME_NUDGE_CLASS = "bd-name-nudge";

interface NudgeState {
  regex: RegExp | null;
  decorations: DecorationSet;
}

const nameNudgeKey = new PluginKey<NudgeState>("nameNudge");

function buildDecorations(doc: ProseMirrorNode, regex: RegExp | null): DecorationSet {
  if (!regex) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  // Per text node: a phrase split by a mark change ("a **member**") is not
  // underlined, which is fine for a nudge — the AI output is plain text.
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    for (const [start, end] of findPhraseMatches(node.text, regex)) {
      decorations.push(Decoration.inline(pos + start, pos + end, { class: NAME_NUDGE_CLASS }));
    }
  });
  return DecorationSet.create(doc, decorations);
}

export const NameNudge = Extension.create({
  name: "nameNudge",

  addProseMirrorPlugins() {
    return [
      new Plugin<NudgeState>({
        key: nameNudgeKey,
        state: {
          init: () => ({ regex: null, decorations: DecorationSet.empty }),
          apply(tr, prev, _old, newState) {
            const phrases = tr.getMeta(nameNudgeKey) as readonly string[] | undefined;
            if (phrases) {
              const regex = buildPhraseRegex(phrases);
              return { regex, decorations: buildDecorations(newState.doc, regex) };
            }
            if (!tr.docChanged) return prev;
            return { regex: prev.regex, decorations: buildDecorations(newState.doc, prev.regex) };
          },
        },
        props: {
          decorations(state) {
            return nameNudgeKey.getState(state)?.decorations;
          },
          handleClick(view, pos) {
            if (!view.editable) return false;
            const hit = nameNudgeKey
              .getState(view.state)
              ?.decorations.find(pos, pos)
              .find((d) => d.from <= pos && pos <= d.to);
            if (!hit) return false;
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, hit.from, hit.to)));
            return true;
          },
        },
      }),
    ];
  },
});

/** Swap in the phrase list (and redraw the underlines). */
export function setNameNudgePhrases(editor: Editor, phrases: readonly string[]) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(nameNudgeKey, phrases));
}
