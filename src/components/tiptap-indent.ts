/**
 * Paragraph and heading indent for the finalized-minutes editor.
 *
 * Stored as `style="margin-left: 0.5in"` per level so the sanitizer, the .docx
 * walker and the PDF renderer each read it from the HTML with no side channel.
 * Tab / Shift+Tab and the toolbar buttons share the same two commands: inside a
 * list they sink / lift the item (the usual nesting) — and the first bullet,
 * which cannot nest, moves the whole list — elsewhere they step the block's indent. In a table Tab is left to the table (next cell).
 */
import { Extension, type CommandProps, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

export const INDENT_STEP_INCHES = 0.5;
export const MAX_INDENT_LEVEL = 8;

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    indent: {
      indent: () => ReturnType;
      outdent: () => ReturnType;
    };
  }
}

export const Indent = Extension.create({
  name: "indent",

  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "bulletList", "orderedList"],
        attributes: {
          indent: {
            default: 0,
            parseHTML: (el) => {
              const m = (el.style.marginLeft ?? "").match(/^(\d+(?:\.\d+)?)in$/);
              const level = m ? Math.round(Number(m[1]) / INDENT_STEP_INCHES) : 0;
              return Math.min(Math.max(level, 0), MAX_INDENT_LEVEL);
            },
            renderHTML: (attrs) =>
              attrs.indent > 0
                ? { style: `margin-left: ${attrs.indent * INDENT_STEP_INCHES}in` }
                : {},
          },
        },
      },
    ];
  },

  addCommands() {
    const LISTS = ["bulletList", "orderedList"];
    const clamp = (n: number) => Math.min(Math.max(n, 0), MAX_INDENT_LEVEL);

    /** The outermost list around the cursor: where the whole list's indent lives. */
    const outerList = (state: EditorState) => {
      const $from = state.selection.$from;
      let outer: { pos: number; node: ProseMirrorNode } | null = null;
      let count = 0;
      for (let d = $from.depth; d > 0; d--) {
        const node = $from.node(d);
        if (LISTS.includes(node.type.name)) {
          outer = { pos: $from.before(d), node };
          count++;
        }
      }
      return { outer, count };
    };

    const stepList = (
      delta: 1 | -1,
      editor: Editor,
      state: EditorState,
      tr: Transaction,
      dispatch: CommandProps["dispatch"]
    ) => {
      const { outer, count } = outerList(state);
      // Nested items move by nesting. The first bullet has nothing above it to
      // nest under, so it (and with it the whole list) shifts instead.
      if (delta > 0 && editor.commands.sinkListItem("listItem")) return true;
      if (delta < 0 && count > 1) return editor.commands.liftListItem("listItem");
      if (outer) {
        const current = outer.node.attrs.indent ?? 0;
        const next = clamp(current + delta);
        if (next !== current) {
          if (dispatch) dispatch(tr.setNodeMarkup(outer.pos, undefined, { ...outer.node.attrs, indent: next }));
          return true;
        }
      }
      return delta < 0 ? editor.commands.liftListItem("listItem") : false;
    };

    const step = (delta: 1 | -1) => () => ({ editor, state, tr, dispatch }: CommandProps) => {
      if (editor.isActive("listItem")) return stepList(delta, editor, state, tr, dispatch);
      const { from, to } = state.selection;
      let changed = false;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name !== "paragraph" && node.type.name !== "heading") return;
        const current = node.attrs.indent ?? 0;
        const next = clamp(current + delta);
        if (next !== current) {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next });
          changed = true;
        }
      });
      if (changed && dispatch) dispatch(tr);
      return changed;
    };
    return { indent: step(1), outdent: step(-1) };
  },

  addKeyboardShortcuts() {
    return {
      // Always swallow Tab here so focus never leaves the page text; a table
      // is the exception, where Tab means "next cell" and belongs to it.
      Tab: () => (this.editor.isActive("table") ? false : (this.editor.commands.indent(), true)),
      "Shift-Tab": () =>
        this.editor.isActive("table") ? false : (this.editor.commands.outdent(), true),
    };
  },
});
