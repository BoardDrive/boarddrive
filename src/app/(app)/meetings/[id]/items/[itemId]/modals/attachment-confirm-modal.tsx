"use client";

import { ModalBody, ModalFooter, ModalHeader, ModalTitle } from "@/components/modal-shell";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { LockedTooltip } from "@/components/locked-tooltip";
import { useFirstPagePreview } from "@/components/first-page-preview";
import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  AttachmentPrivacyChoice,
  AttachmentPrivacyStatus,
  useAttachmentPrivacyCheck,
} from "@/components/attachment-privacy-notice";

export interface PendingAttachment {
  id: string;
  fileName: string;
  description?: string;
  mimeType: string;
  fileSize: number;
  driveFileId: string | null;
  storageKey?: string | null;
  storageProvider?: string | null;
  url?: string;
  originalFileName: string;
  piiCounts?: Record<string, number>;
  isPrivate?: boolean;
  aiConsent?: boolean;
}

export interface PendingEdit {
  fileName: string;
  description: string;
  isPrivate: boolean;
}

interface AttachmentConfirmModalProps {
  /**
   * The saved attachment, once the server has finished with it. Null while
   * the file is still uploading or being described — the dialog is already
   * open then (see `processing`), showing the page and progress.
   */
  attachment: PendingAttachment | null;
  /** The file still on its way: shown with its progress until `attachment` arrives. */
  processing?: { file: File; progress: number; aiDescribes: boolean } | null;
  /**
   * The file as picked, still in the browser — the preview draws from this,
   * so it appears before the server has the file. Absent for a Drive pick.
   */
  previewFile?: File;
  /** The saved file's route, for a preview when there is no local file. */
  previewUrl?: string;
  /** Total queued uploads, for the "1 of N" counter. */
  pendingCount: number;
  edit: PendingEdit;
  onEditChange: (next: PendingEdit) => void;
  /** A private item forces its attachments private. */
  itemIsPrivate: boolean;
  /** More files queued behind this one — changes the confirm label. */
  hasMorePending: boolean;
  onCancel: () => void;
  /** `isPrivate` overrides the dialog's switch: the flagged-file "Add as …" buttons. */
  onConfirm: (overrides?: { isPrivate?: boolean }) => void;
  /** Set by the caller when the last confirm attempt failed. Cleared on the next attempt or on cancel. */
  error?: string | null;
  confirming?: boolean;
  /** The Cancel (discard this upload) request is still on its way. */
  cancelling?: boolean;
  /** Where the attachment lives, for the privacy check's result (beta). */
  location: { meetingId: string; sectionId: string; itemId: string };
}

/** Review step before a queued upload becomes an attachment. */
export default function AttachmentConfirmModal({
  attachment,
  processing,
  previewFile,
  previewUrl,
  pendingCount,
  edit,
  onEditChange,
  itemIsPrivate,
  hasMorePending,
  onCancel,
  onConfirm,
  error,
  confirming = false,
  cancelling = false,
  location,
}: AttachmentConfirmModalProps) {
  const showPrivateNotice = itemIsPrivate || edit.isPrivate;
  // "" while processing: the check has nothing to ask about yet.
  const privacy = useAttachmentPrivacyCheck({ ...location, attachmentId: attachment?.id ?? "" });

  // ── First-page preview (shared with Edit Attachment) ─────────────────
  // Drawn from the local file when there is one, so it can be ready long
  // before the description is; otherwise from the saved file's route.
  const fileName = attachment?.originalFileName ?? processing?.file.name ?? "";
  const { wide, aside } = useFirstPagePreview({
    file: processing?.file ?? previewFile,
    url: previewUrl,
    mimeType: attachment?.mimeType ?? processing?.file.type ?? "",
    fileName,
    fileSize: attachment?.fileSize ?? processing?.file.size ?? 0,
  });
  // A flagged file that could still go public: the footer asks public or
  // private instead of the Private switch, so the choice can't be skipped.
  const showsChoice = !!privacy.flaggedLevel && !itemIsPrivate;
  const [choice, setChoice] = useState<"public" | "private" | null>(null);
  // Hold "Add" on a file headed for the public agenda until the check answers.
  const waitingOnCheck = privacy.checking && !itemIsPrivate && !edit.isPrivate;

  // ── The preparing checklist ───────────────────────────────────────────
  // Only steps the dialog can actually see finish: the upload (real %), the
  // server reading and describing the file (one call — it reports nothing in
  // between, so it is one step), and the privacy check when it applies.
  const aiDescribes = attachment ? attachment.aiConsent === true : processing?.aiDescribes ?? true;
  // The check's first answer says whether it runs for this district at all.
  const checkKnown = !!attachment && (privacy.check !== null || !privacy.checking);
  const checkStep = !!attachment && !itemIsPrivate && !edit.isPrivate && !!privacy.check?.enabled;
  const prepared = !!attachment && checkKnown && !(checkStep && privacy.checking);
  const uploadPct = attachment ? 100 : Math.min(100, Math.round(((processing?.progress ?? 0) / 70) * 100));
  const steps: PrepStep[] = [
    {
      label: "Upload the file",
      state: attachment || uploadPct >= 100 ? "done" : "active",
      detail: attachment || uploadPct >= 100 ? undefined : `${uploadPct}%`,
    },
    {
      label: aiDescribes ? "Read the file and write a name and description" : "Prepare the file name",
      state: attachment ? "done" : uploadPct >= 100 ? "active" : "waiting",
    },
    ...(checkStep
      ? [{ label: "Check for confidential records", state: privacy.checking ? "active" : "done" } as PrepStep]
      : []),
  ];

  return (
    // A Radix dialog, not ModalShell, so it also works stacked on another
    // Radix dialog — the Add Item wizard opens it over itself, and a plain
    // overlay there sits under the wizard's pointer and focus lock.
    // Only Cancel closes it: Escape or a stray click outside would discard an
    // upload the person never chose to throw away.
    <Dialog open onOpenChange={() => {}}>
    <DialogContent
      onEscapeKeyDown={(e) => e.preventDefault()}
      // Radix would focus the first button — Cancel, which discards the
      // upload — so a stray Enter would throw the file away.
      onOpenAutoFocus={(e) => e.preventDefault()}
      onInteractOutside={(e) => e.preventDefault()}
      // Starts at the form's width and grows when the first page is ready —
      // max-width animates, so the page slides in rather than jumping.
      className={cn(
        "flex flex-col p-0 rounded-none md:rounded-2xl h-[100dvh] max-w-none md:h-auto md:max-h-[calc(100vh-2rem)]",
        "transition-[max-width] duration-300 ease-out",
        wide ? "md:max-w-[860px]" : "md:max-w-lg"
      )}
    >
      <DialogTitle className="sr-only">Review Attachment</DialogTitle>
      <ModalHeader>
        <div className="flex items-center justify-between">
          <ModalTitle>Review Attachment</ModalTitle>
          {pendingCount > 1 && (
            <span
              className="font-medium px-3 py-1 rounded-full"
              style={{ background: "var(--accent-100)", color: "var(--accent-700)", fontSize: "0.8125rem" }}
            >
              1 of {pendingCount}
            </span>
          )}
        </div>
        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          {!prepared
            ? "Preparing this file. Its name and description will appear here."
            : attachment.aiConsent
            ? "Review the AI-generated details before adding this file."
            : "Review the file name and description before adding this file."}
        </p>
      </ModalHeader>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {aside}
      <ModalBody className="space-y-4">
        {!prepared || !attachment ? (
          <PreparingSteps fileName={fileName} steps={steps} />
        ) : (
        <>
        <div>
          <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Original filename
          </label>
          <div
            className="px-3 py-2 rounded-lg truncate"
            style={{ background: "var(--surface)", color: "var(--text-light)", fontSize: "0.9375rem", border: "1px solid var(--border-light)" }}
          >
            {attachment.originalFileName}
          </div>
        </div>

        <div>
          <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            File name
          </label>
          <input
            type="text"
            value={edit.fileName}
            onChange={(e) => onEditChange({ ...edit, fileName: e.target.value })}
            className="w-full rounded-lg px-3 py-2 transition-colors"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
          />
        </div>

        <div>
          <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Description
          </label>
          <textarea
            value={edit.description}
            onChange={(e) => onEditChange({ ...edit, description: e.target.value })}
            rows={3}
            placeholder="File description"
            className="w-full rounded-lg px-3 py-2 leading-relaxed resize-y transition-colors"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.9375rem" }}
          />
        </div>

        <AttachmentPrivacyStatus state={privacy} showsChoice={showsChoice} />

        {!showsChoice && (
          <>
        <div className="flex items-center justify-between">
          <label className="font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Private attachment
          </label>
          {itemIsPrivate ? (
            <LockedTooltip text="Locked: this item is private, so attachments must also be private.">
              <button
                type="button"
                disabled
                aria-label="Attachment is locked private"
                className="relative inline-flex h-6 w-11 items-center rounded-full disabled:cursor-not-allowed"
                style={{ background: "var(--danger)", opacity: 0.85 }}
              >
                <span
                  className="inline-block h-4 w-4 rounded-full bg-white shadow-sm"
                  style={{ transform: "translateX(24px)" }}
                />
              </button>
            </LockedTooltip>
          ) : (
            <button
              type="button"
              onClick={() => onEditChange({ ...edit, isPrivate: !edit.isPrivate })}
              className="relative inline-flex h-6 w-11 items-center rounded-full"
              style={{ backgroundColor: edit.isPrivate ? "#9f1239" : "#9ca3af" }}
            >
              <span
                className="inline-block h-4 w-4 rounded-full bg-white transition-transform shadow-sm"
                style={{ transform: edit.isPrivate ? "translateX(24px)" : "translateX(4px)" }}
              />
            </button>
          )}
        </div>
        {showPrivateNotice && (
          <p style={{ color: "var(--danger)", fontSize: "0.875rem", marginTop: "-8px" }}>
            This file will only be visible to admins, superusers, and board members.
          </p>
        )}
          </>
        )}

        {error && (
          <p
            className="rounded-lg px-3 py-2.5"
            style={{ background: "var(--danger-bg)", color: "var(--danger)", border: "1px solid var(--danger)", fontSize: "0.875rem" }}
          >
            {error}
          </p>
        )}
        </>
        )}
      </ModalBody>
      </div>

      {showsChoice ? (
        <ModalFooter
          className="flex flex-col gap-3"
          style={{ background: "var(--danger-bg)", borderTop: "1px solid var(--danger)" }}
        >
          <AttachmentPrivacyChoice state={privacy} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
                  onClick={onCancel}
                  disabled={confirming || cancelling}
                  className="px-4 py-2.5 md:px-5 rounded-lg font-medium transition-colors disabled:opacity-50"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                >
                  {cancelling && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                  {cancelling ? "Discarding…" : "Cancel"}
                </button>
            <button
              onClick={() => {
                setChoice("public");
                onConfirm({ isPrivate: false });
              }}
              disabled={!edit.fileName.trim() || confirming || cancelling}
              className="px-4 py-2.5 md:px-5 rounded-lg font-medium transition-colors disabled:opacity-50"
              style={{ background: "var(--card, #ffffff)", color: "var(--text)", border: "1px solid var(--border)", fontSize: "0.9375rem" }}
            >
              {confirming && choice === "public" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {confirming && choice === "public" ? "Adding…" : <>Add as public{hasMorePending ? " & next" : ""}</>}
            </button>
            <button
              onClick={() => {
                setChoice("private");
                onConfirm({ isPrivate: true });
              }}
              disabled={!edit.fileName.trim() || confirming || cancelling}
              className="px-4 py-2.5 md:px-5 rounded-lg font-semibold text-white transition-all duration-200 hover:shadow-md disabled:opacity-50"
              style={{ background: "var(--private, #9f1239)", fontSize: "0.9375rem" }}
            >
              {confirming && choice === "private" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {confirming && choice === "private" ? "Adding…" : <>Add as private{hasMorePending ? " & next" : ""}</>}
            </button>
          </div>
        </ModalFooter>
      ) : (
        <ModalFooter className="flex items-center justify-end gap-3">
        <button
          onClick={onCancel}
          disabled={confirming || cancelling}
          className="px-4 py-2.5 md:px-5 rounded-lg font-medium transition-colors disabled:opacity-50"
          style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
        >
          {cancelling && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {cancelling ? "Discarding…" : "Cancel"}
        </button>
        <button
          onClick={() => onConfirm()}
          disabled={!prepared || !edit.fileName.trim() || confirming || cancelling || waitingOnCheck}
          className="px-4 py-2.5 md:px-5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md disabled:opacity-50"
          style={{ background: "var(--primary-900)", fontSize: "0.9375rem" }}
        >
          {(!prepared || confirming || waitingOnCheck) && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
          {!prepared ? "Preparing…" : confirming ? "Adding…" : waitingOnCheck ? "Checking file…" : hasMorePending ? "Add & Next" : "Add Attachment"}
        </button>
        </ModalFooter>
      )}
    </DialogContent>
    </Dialog>
  );
}

type PrepStep = { label: string; state: "waiting" | "active" | "done"; detail?: string };

/**
 * The form's place while the file is prepared: what is known (the original
 * name), then each step with a spinner that turns into a check. The filled
 * form replaces this once every step is done.
 */
function PreparingSteps({ fileName, steps }: { fileName: string; steps: PrepStep[] }) {
  return (
    <>
      <div>
        <label className="block font-medium mb-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          Original filename
        </label>
        <div
          className="px-3 py-2 rounded-lg truncate"
          style={{ background: "var(--surface)", color: "var(--text-light)", fontSize: "0.9375rem", border: "1px solid var(--border-light)" }}
        >
          {fileName}
        </div>
      </div>
      <ol className="flex flex-col gap-3 pt-1" aria-live="polite">
        {steps.map((step) => (
          <li
            key={step.label}
            className="flex items-center gap-2.5 transition-colors"
            style={{
              fontSize: "0.9375rem",
              color: step.state === "waiting" ? "var(--text-light)" : step.state === "active" ? "var(--text)" : "var(--text-muted)",
              fontWeight: step.state === "active" ? 500 : 400,
            }}
          >
            <span
              className="grid size-5 shrink-0 place-items-center rounded-full transition-colors"
              style={
                step.state === "done"
                  ? { background: "var(--accent-700, #0a6c44)" }
                  : step.state === "waiting"
                  ? { border: "2px solid var(--border-light)" }
                  : undefined
              }
              aria-hidden
            >
              {step.state === "done" ? (
                <Check className="size-3.5 text-white" strokeWidth={3} />
              ) : step.state === "active" ? (
                <Loader2 className="size-5 animate-spin" style={{ color: "var(--primary-600)" }} />
              ) : null}
            </span>
            <span className="min-w-0 flex-1">
              {step.label}
              <span className="sr-only">
                {step.state === "done" ? " (done)" : step.state === "active" ? " (in progress)" : " (waiting)"}
              </span>
            </span>
            {step.detail && (
              <span className="tabular-nums" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                {step.detail}
              </span>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}
