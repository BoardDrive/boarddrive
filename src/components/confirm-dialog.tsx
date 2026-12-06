"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import BoardDriveLoader from "@/components/boarddrive-loader";

interface ConfirmDialogProps {
  open: boolean;
  /** Called when the dialog is dismissed (Cancel, Escape, overlay click). */
  onCancel: () => void;
  title: string;
  description: ReactNode;
  /** Title color. Destructive actions get the danger tone. */
  tone?: "primary" | "destructive";
  /** Extra body between the description and the footer (e.g. a confirm input). */
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** Button style for the confirm action. "warning" is the amber status-change tone. */
  confirmTone?: "default" | "destructive" | "warning";
  confirmDisabled?: boolean;
  /** Caption under the animated mark while an async confirm is in flight. */
  busyLabel?: string;
  onConfirm: () => void | Promise<void>;
  /**
   * A Google Picker opened from inside this dialog is on screen. The Picker
   * renders outside the dialog's DOM, so the dialog drops its focus trap
   * (`modal={false}`) and ignores outside clicks and Escape until it closes —
   * the same host pattern as DriveConnectModal.
   */
  yieldToPicker?: boolean;
}

/**
 * Shared confirm/cancel modal. Layout matches SuccessDialog so the handoff
 * from "are you sure?" to "working / done" doesn't change chrome mid-click.
 *
 * Clicking confirm that returns a Promise swaps the copy for the animated
 * BoardDrive mark immediately, so a slow endpoint is not a frozen dialog.
 */
export default function ConfirmDialog({
  open,
  onCancel,
  title,
  description,
  tone = "primary",
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  confirmTone = "default",
  confirmDisabled = false,
  busyLabel = "Working…",
  onConfirm,
  yieldToPicker = false,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) setPending(false);
  }, [open]);

  const handleConfirm = async () => {
    if (pending || confirmDisabled) return;
    const result = onConfirm();
    if (result && typeof result.then === "function") {
      setPending(true);
      try {
        await result;
      } finally {
        setPending(false);
      }
    }
  };

  const confirmButtonStyle =
    confirmTone === "destructive"
      ? { background: "var(--danger)", color: "#fff", border: "1px solid var(--danger)" }
      : confirmTone === "warning"
        ? { background: "var(--warning)", color: "#fff", border: "1px solid var(--warning)" }
        : {
            background: "var(--primary-900)",
            color: "#fff",
            border: "1px solid var(--primary-600)",
          };

  return (
    <Dialog
      open={open}
      modal={!yieldToPicker}
      onOpenChange={(v) => { if (!v && !pending && !yieldToPicker) onCancel(); }}
    >
      <DialogContent
        className="max-w-[440px] p-8 text-center"
        aria-busy={pending}
        onPointerDownOutside={(e) => { if (pending || yieldToPicker) e.preventDefault(); }}
        onInteractOutside={(e) => { if (yieldToPicker) e.preventDefault(); }}
        onEscapeKeyDown={(e) => { if (pending || yieldToPicker) e.preventDefault(); }}
      >
        {pending ? (
          <>
            <div className="mx-auto mb-4 flex items-center justify-center" style={{ width: 56, height: 56 }}>
              <BoardDriveLoader size={56} className="text-[var(--primary-700)]" label={busyLabel} />
            </div>
            <DialogTitle
              className="font-semibold tracking-tight mb-2"
              style={{ fontFamily: "var(--font-display)", fontSize: "1.375rem", color: "var(--text)" }}
            >
              {busyLabel}
            </DialogTitle>
            <DialogDescription className="sr-only">{title}</DialogDescription>
          </>
        ) : (
          <>
            <DialogTitle
              className="font-semibold tracking-tight mb-2"
              style={{
                fontFamily: "var(--font-display)",
                fontSize: "1.375rem",
                color: tone === "destructive" ? "var(--danger)" : "var(--text)",
              }}
            >
              {title}
            </DialogTitle>
            <div
              style={{
                color: "var(--text-muted)",
                fontSize: "0.9375rem",
                marginBottom: children ? "1rem" : "1.5rem",
              }}
            >
              {description}
            </div>
            <DialogDescription className="sr-only">
              {typeof description === "string" ? description : title}
            </DialogDescription>
            {children && (
              <div className="mb-6 space-y-3 text-left">
                {children}
              </div>
            )}
            <div className="flex flex-col-reverse items-stretch justify-center gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex h-10 items-center justify-center rounded-md px-5 font-semibold transition-all hover:brightness-110 active:scale-[0.98]"
                style={{
                  fontSize: "0.875rem",
                  background: "var(--surface)",
                  color: "var(--text-muted)",
                  border: "1px solid var(--border)",
                }}
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirm()}
                disabled={confirmDisabled}
                className="inline-flex h-10 items-center justify-center rounded-md px-5 font-semibold transition-all hover:brightness-110 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
                style={{
                  fontSize: "0.9375rem",
                  ...confirmButtonStyle,
                }}
              >
                {confirmLabel}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
