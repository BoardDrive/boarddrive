"use client";

import { Sparkles, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useFirstPagePreview } from "@/components/first-page-preview";
import { cn } from "@/lib/utils";

export interface AttachmentEdit {
  id: string;
  fileName: string;
  description: string;
  isPrivate: boolean;
  /** The longer write-up. A model writes the first draft; this dialog can edit it. */
  aiSummary?: string | null;
  /**
   * The stored file, for the first-page column (the same one Review
   * Attachment shows on upload). Absent for a link or pasted HTML, which
   * have no page to draw — the dialog then stays narrow.
   */
  preview?: { url: string; mimeType: string; fileSize?: number } | null;
}

interface EditAttachmentModalProps {
  /** The attachment being edited, or null when the dialog is closed. */
  value: AttachmentEdit | null;
  onChange: (next: AttachmentEdit) => void;
  onClose: () => void;
  onSave: () => void;
  /**
   * The item or its section is private, so this file cannot be made public
   * on its own. The toggle is shown but locked, with the reason as its title.
   */
  privacyLocked?: boolean;
  privacyLockedReason?: string;
  /**
   * Re-run AI naming/description on the file already stored for this
   * attachment. Omitted entirely when the district can't reach it (feature
   * off, or the signed-in role can't call the route) rather than shown
   * disabled — the button's absence is the gate, not a tooltip.
   */
  onGenerate?: () => void;
  generating?: boolean;
  /** Set by the caller when the last Save or Generate call failed. Cleared by the caller on the next attempt or on close. */
  error?: string | null;
  saving?: boolean;
  /**
   * The background summary workflow is still writing. Driven by the caller's
   * `useAttachmentSummaryPoll`; the caller must also leave `aiSummary` out of
   * its PATCH while this is true, or it would save the null that regenerate
   * wrote over a summary that has since landed.
   */
  summaryPending?: boolean;
  /** Polling ran out of patience — the workflow may still finish later. */
  summaryTimedOut?: boolean;
}

/**
 * Rename an already-attached file, rewrite its description and summary, and
 * set whether it is board-only.
 *
 * Both the add-item composer and the full item editor show the file name as
 * plain text inside its tile and open this on click, rather than parking two
 * bordered inputs in every row. Shared so the two surfaces cannot drift on
 * what "edit an attachment" means.
 */
export default function EditAttachmentModal({
  value,
  onChange,
  onClose,
  onSave,
  privacyLocked = false,
  privacyLockedReason,
  onGenerate,
  generating = false,
  error,
  saving = false,
  summaryPending = false,
  summaryTimedOut = false,
}: EditAttachmentModalProps) {
  // Hidden for a district with no AI rather than shown empty: an "AI Summary"
  // box that can never fill is just a question the page cannot answer.
  const showSummary = !!onGenerate || !!value?.aiSummary || summaryPending || summaryTimedOut;
  const { wide, aside } = useFirstPagePreview({
    url: value?.preview?.url,
    mimeType: value?.preview?.mimeType ?? "",
    fileName: value?.fileName ?? "",
    fileSize: value?.preview?.fileSize,
  });

  return (
    <Dialog open={!!value} onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* Grows from the form's width when the first page is ready — same
          behaviour as Review Attachment. */}
      <DialogContent
        className={cn(
          "max-w-lg p-0 transition-[max-width] duration-300 ease-out max-h-[90vh] flex flex-col",
          wide && "md:max-w-[860px]",
        )}
      >
        <DialogTitle className="sr-only">Edit Attachment</DialogTitle>
        <div className="px-6 py-5 flex-shrink-0 border-b border-border flex items-center justify-between gap-3">
          <h2
            className="font-semibold tracking-tight text-2xl text-primary"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Edit Attachment
          </h2>
          {onGenerate && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={generating || summaryPending}
              onClick={onGenerate}
              className="shrink-0 gap-1.5"
              title="Read the file again and regenerate its name, description, and summary."
            >
              {generating ? (
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.75} />
              ) : (
                <Sparkles className="w-4 h-4" strokeWidth={1.75} />
              )}
              {generating ? "Generating…" : "Generate"}
            </Button>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {aside}
        <div className="px-6 py-5 space-y-4 min-w-0 flex-1 overflow-y-auto">
          <div>
            <Label htmlFor="edit-att-filename">File name</Label>
            <Input
              id="edit-att-filename"
              value={value?.fileName ?? ""}
              onChange={(e) => value && onChange({ ...value, fileName: e.target.value })}
            />
          </div>

          <div>
            <Label htmlFor="edit-att-description">Description</Label>
            <Textarea
              id="edit-att-description"
              value={value?.description ?? ""}
              onChange={(e) => value && onChange({ ...value, description: e.target.value })}
              rows={3}
              placeholder="File description"
              className="resize-y"
            />
          </div>

          {showSummary && (
            <div>
              <Label
                htmlFor="edit-att-summary"
                className="flex items-center gap-1.5"
                style={{ color: "var(--primary-700)" }}
              >
                <Sparkles className="w-3.5 h-3.5" strokeWidth={1.75} />
                AI Summary
                {summaryPending && (
                  <span className="inline-flex items-center gap-1 font-normal text-muted-foreground">
                    <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.75} />
                    writing…
                  </span>
                )}
              </Label>
              <Textarea
                id="edit-att-summary"
                value={value?.aiSummary ?? ""}
                onChange={(e) => value && onChange({ ...value, aiSummary: e.target.value })}
                disabled={summaryPending}
                rows={4}
                placeholder={
                  summaryPending
                    ? "Reading the file and writing a summary…"
                    : "No summary yet. Generate one, or write your own."
                }
                className="resize-y"
              />
              {summaryTimedOut && (
                <p className="mt-1 text-xs text-muted-foreground">
                  The summary is taking longer than usual. It will appear here next
                  time you open this file — or write your own now.
                </p>
              )}
            </div>
          )}

          <div className="flex items-center justify-between">
            <Label className="mb-0">Private attachment</Label>
            <button
              type="button"
              disabled={privacyLocked}
              title={privacyLocked ? privacyLockedReason : undefined}
              aria-label={value?.isPrivate ? "Private attachment" : "Public attachment"}
              onClick={() => value && !privacyLocked && onChange({ ...value, isPrivate: !value.isPrivate })}
              className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-85"
              style={{ background: value?.isPrivate ? "var(--private)" : "hsl(var(--shad-muted-fg))" }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
                style={{ transform: value?.isPrivate ? "translateX(24px)" : "translateX(4px)" }}
              />
            </button>
          </div>
          {value?.isPrivate && (
            <p className="text-sm text-destructive -mt-2">
              This file will only be visible to admins, superusers, and board members.
            </p>
          )}

          {error && (
            <p className="rounded-lg px-3 py-2.5 text-sm bg-destructive/10 text-destructive border border-destructive/30">
              {error}
            </p>
          )}
        </div>
        </div>

        <div className="px-6 py-4 flex items-center justify-end gap-3 flex-shrink-0 border-t border-border">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button loading={saving} onClick={onSave} disabled={!value?.fileName.trim()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
