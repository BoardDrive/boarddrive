/**
 * The extension sets every rich-text field in the app mounts.
 *
 * Two configurations, and the difference between them is a product decision
 * rather than a styling one:
 *
 *   "full"              the item editor — headings, italic, underline, alignment
 *   "lists-and-tables"  minutes — bold, lists and tables only
 *   "document"          finalized minutes — italic, underline and alignment
 *                       too, because the finalized .docx renders them (the
 *                       rich mode of `minutes-mode-docx.ts`), and headings,
 *                       which are how its size picker stores 13, 15 and 17pt
 *
 * Minutes export at a single body size with bold/italic as the only run styles
 * (see the style-rule comment atop `src/ee/minutes/minutes-mode-docx.ts`), so
 * registering headings on a minutes field would offer a control the .docx
 * silently drops. That rule is why this lives in one place: the minutes
 * editors (List and Cards) and the finalized document all mount it, and a mark
 * added to one and not the others would show up as fields that export
 * differently.
 */
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import TextAlign from "@tiptap/extension-text-align";
import Placeholder from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { Indent } from "@/components/tiptap-indent";

export type EditorFeatures = "full" | "lists-and-tables" | "document";

export function buildEditorExtensions(features: EditorFeatures, placeholder: string) {
  if (features === "lists-and-tables") {
    return [
      // Bold stays on so this toolbar carries the same tools as every other
      // one (the minutes DOCX renders bold runs); headings stay off because
      // minutes export at a single body size.
      StarterKit.configure({
        italic: false,
        strike: false,
        code: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        heading: false,
        link: { openOnClick: false },
      }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder }),
    ];
  }
  if (features === "document") {
    return [
      // Underline ships in StarterKit v3. Off: what the finalized .docx would
      // drop — strike, inline code, code blocks, quotes, rules.
      StarterKit.configure({
        strike: false,
        code: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        // The size picker's 13 / 15 / 17pt (BLOCK_POINT_SIZES); offered as
        // sizes, never as headings.
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false },
      }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Indent,
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder }),
    ];
  }
  return [
    StarterKit.configure({ link: { openOnClick: false } }),
    Underline,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TableKit.configure({ table: { resizable: false } }),
    Placeholder.configure({ placeholder }),
  ];
}
