"use client";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import BoardDriveLoader from "@/components/boarddrive-loader";

interface SuccessDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  body: React.ReactNode;
  confirmLabel?: string;
  ariaId?: string;
  /**
   * In-flight twin of the success state: same chrome, folder mark where the
   * check lives, no Done button. Used while a meeting status change is running.
   */
  busy?: boolean;
}

export default function SuccessDialog({
  open,
  onClose,
  title,
  body,
  confirmLabel = "Done",
  busy = false,
}: SuccessDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent
        className="max-w-[440px] p-8 text-center"
        aria-busy={busy}
        onPointerDownOutside={(e) => { if (busy) e.preventDefault(); }}
        onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }}
      >
        {busy ? (
          <div className="mx-auto mb-4 flex items-center justify-center" style={{ width: 56, height: 56 }}>
            <BoardDriveLoader size={56} className="text-[var(--primary-700)]" label={title} />
          </div>
        ) : (
          /* CSS keyframe rather than a framer-motion spring: this dialog is
             imported by /archive, and a 56px badge pop-in is not worth putting
             an animation runtime on a public page's critical path. The
             back-out easing approximates the previous spring's overshoot. */
          <div
            className="success-dialog-badge mx-auto mb-4 flex items-center justify-center rounded-full"
            style={{ width: 56, height: 56, background: "var(--success-bg)", color: "var(--success)" }}
          >
            <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
            </svg>
          </div>
        )}
        <DialogTitle
          className="font-semibold tracking-tight mb-2"
          style={{ fontFamily: "var(--font-display)", fontSize: "1.375rem", color: "var(--text)" }}
        >
          {title}
        </DialogTitle>
        <div
          style={{
            color: "var(--text-muted)",
            fontSize: "0.9375rem",
            marginBottom: busy ? 0 : "1.5rem",
          }}
        >
          {body}
        </div>
        {!busy && (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center font-semibold px-5 h-10 rounded-md transition-all hover:brightness-110 active:scale-[0.98]"
            style={{
              fontSize: "0.875rem",
              background: "var(--primary-900)",
              color: "#fff",
              border: "1px solid var(--primary-600)",
            }}
            autoFocus
          >
            {confirmLabel}
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
