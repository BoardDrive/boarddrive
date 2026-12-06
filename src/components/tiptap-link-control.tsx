"use client";

import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { normalizeLinkInput } from "@/lib/attachments/url";

/**
 * Link state + actions for a TipTap toolbar's Link button. Both
 * description-editor.tsx and rich-text-editor.tsx need the identical
 * behavior (open pre-filled with the current href, apply, remove) but style
 * their own trigger button differently, so this is a hook rather than a
 * ready-made button — each toolbar renders its own trigger and wraps it with
 * <LinkPopover>.
 */
export function useLinkControl(editor: Editor | null) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");

  const onOpenChange = (next: boolean) => {
    if (next) setUrl(editor?.getAttributes("link").href ?? "");
    setOpen(next);
  };

  const apply = () => {
    if (!editor) return;
    const trimmed = url.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setOpen(false);
      return;
    }
    // Bare "example.com" or "www.example.com" is a common way to type a link —
    // assume https rather than making the field reject it and require a scheme.
    const href = normalizeLinkInput(trimmed);
    if (editor.state.selection.empty) {
      // No text selected — nothing for the mark to attach to, so insert the
      // URL itself as the linked text, same as pasting a bare link.
      editor.chain().focus().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    setOpen(false);
  };

  const remove = () => {
    editor?.chain().focus().unsetLink().run();
    setOpen(false);
  };

  return {
    open,
    onOpenChange,
    url,
    setUrl,
    apply,
    remove,
    isActive: editor?.isActive("link") ?? false,
  };
}

export function LinkPopover({
  control,
  trigger,
}: {
  control: ReturnType<typeof useLinkControl>;
  trigger: React.ReactNode;
}) {
  // Mount inside the enclosing modal Dialog when there is one — the
  // fullscreen description editor and the mobile editor are both Dialogs. A
  // popover portalled to <body> there is outside the Dialog's focus trap,
  // which pulls focus back and closes it in the same tick: the URL field never
  // appeared, so on a phone a link could not be added at all. See the note on
  // `container` in ui/popover.tsx. The wrapper is display:contents, so it adds
  // no box to the toolbar's layout; it is only somewhere to look up from.
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const container = (anchor?.closest('[role="dialog"]') as HTMLElement | null) ?? undefined;
  return (
    <span ref={setAnchor} className="contents">
      <Popover open={control.open} onOpenChange={control.onOpenChange}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent container={container} className="w-72 p-2" align="start">
          <div className="flex flex-col gap-2">
            <Input
              autoFocus
              placeholder="https://example.com"
              value={control.url}
              onChange={(e) => control.setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  control.apply();
                }
              }}
              className="h-8 text-sm"
            />
            <div className="flex items-center justify-end gap-2">
              {control.isActive && (
                <Button type="button" variant="ghost" size="sm" onClick={control.remove} className="text-destructive hover:text-destructive">
                  Remove link
                </Button>
              )}
              <Button type="button" size="sm" onClick={control.apply}>
                Apply
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </span>
  );
}
