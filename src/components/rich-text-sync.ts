import type { Editor } from "@tiptap/react";

/**
 * The body of RichTextEditor's content-sync effect: put a `content` prop the
 * parent replaced programmatically into the editor, unless this render is the
 * round trip of the editor's own last edit (`ownUpdate.current`, set in
 * onUpdate — see the comment on the effect in rich-text-editor.tsx).
 */
export function syncExternalContent(
  editor: Pick<Editor, "isDestroyed" | "getHTML" | "commands">,
  content: string,
  ownUpdate: { current: boolean }
): void {
  // A destroyed editor has no schema to serialize with. This happens when the
  // field's page is shown again from a hidden <Activity> boundary: effects
  // reconnect with the destroyed instance before useEditor's replacement —
  // created from the current `content`, so already in sync — renders in and
  // reruns the effect.
  if (editor.isDestroyed) return;
  if (ownUpdate.current) {
    ownUpdate.current = false;
    return;
  }
  if (editor.getHTML() !== content) {
    editor.commands.setContent(content, { emitUpdate: false });
  }
}
