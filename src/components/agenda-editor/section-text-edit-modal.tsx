"use client";

import { useState } from "react";
import { Check, Loader2, Save, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import DescriptionEditor from "@/components/description-editor";
import type { AgendaTextEditorRenderer } from "./types";

/**
 * Split out of agenda-editor.tsx so it can be lazy-loaded.
 *
 * DescriptionEditor pulls TipTap + ProseMirror (~126 kB gzipped), and this
 * modal is the only thing in the agenda editor that uses it. It renders solely
 * while a section's description or recommended action is being edited, so
 * keeping it in the same module put TipTap on the critical path of both
 * /meetings/[id]/edit and /admin/settings/templates for a dialog most visits
 * never open.
 */

export interface SectionTextEditModalProps {
  title: string;
  html: string;
  onSave: (html: string) => void;
  onClose: () => void;
  /** When provided, renders "Save as Draft" + "Submit as Ready" instead of a single Save button */
  onSaveReady?: (html: string) => void;
  /** When provided, renders a "Generate" button that fetches AI-generated text.
   *  Reject with an Error to show its message beside the button; null shows a generic one. */
  onGenerate?: () => Promise<string | null>;
  /** Swap the prose editor. Defaults to the TipTap/HTML one below. */
  renderTextEditor?: AgendaTextEditorRenderer;
}

export default function SectionTextEditModal({ title, html, onSave, onClose, onSaveReady, onGenerate, renderTextEditor }: SectionTextEditModalProps) {
  const [draft, setDraft] = useState(html);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  async function handleGenerate() {
    if (!onGenerate || generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const result = await onGenerate();
      if (result) setDraft(result);
      else setGenerateError("Nothing was generated. Try again.");
    } catch (err) {
      // onGenerate rejects with the reason (the server's own message when it
      // gave one); the paid call must never end with nothing said.
      setGenerateError(
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Couldn't generate text. Try again.",
      );
    } finally {
      setGenerating(false);
    }
  }
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-xl p-0 flex flex-col max-h-[90vh]">
        <DialogHeader className="px-5 py-4 flex-row items-center justify-between gap-2 space-y-0 border-b border-border bg-surface-warm text-left">
          <DialogTitle className="text-lg text-primary" style={{ fontFamily: "var(--font-display)" }}>
            {title}
          </DialogTitle>
          {onGenerate && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleGenerate}
              disabled={generating}
              className="text-[0.8125rem] text-primary transition-transform active:scale-[0.97]"
              title="Generate a recommended action from this section's items"
            >
              {generating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Generating…
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  Generate
                </>
              )}
            </Button>
          )}
        </DialogHeader>
        {generateError && (
          <p
            role="alert"
            className="mx-4 mt-3 rounded-lg px-3 py-2 text-sm md:mx-5"
            style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
          >
            {generateError}
          </p>
        )}
        <div className="p-4 md:p-5 overflow-y-auto flex-1">
          {renderTextEditor ? (
            renderTextEditor({
              value: draft,
              onChange: setDraft,
              placeholder: "Enter text…",
              minHeight: "6rem",
            })
          ) : (
            <DescriptionEditor
              key={html}
              value={draft}
              onChange={setDraft}
              onBlur={() => {}}
              placeholder="Enter text…"
              minHeight="6rem"
            />
          )}
        </div>
        <DialogFooter className="px-4 md:px-5 py-3 border-t border-border">
          <Button variant="outline" onClick={onClose} className="transition-transform active:scale-[0.97]">
            Cancel
          </Button>
          {onSaveReady ? (
            <>
              <Button
                variant="soft"
                onClick={() => { onSave(draft); onClose(); }}
                className="transition-transform active:scale-[0.97]"
              >
                <Save className="w-4 h-4" />
                Save as Draft
              </Button>
              <Button
                onClick={() => { onSaveReady(draft); onClose(); }}
                className="bg-success-bg text-success font-semibold hover:bg-success-bg/80 transition-transform active:scale-[0.97]"
              >
                <Check className="w-4 h-4" />
                Submit as Ready
              </Button>
            </>
          ) : (
            <Button onClick={() => { onSave(draft); onClose(); }} className="transition-transform active:scale-[0.97]">
              Save
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
