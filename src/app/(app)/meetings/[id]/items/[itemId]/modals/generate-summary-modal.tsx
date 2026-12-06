"use client";

import BoardDriveLoader from "@/components/boarddrive-loader";
import ModalShell, {
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSparkleIcon,
  ModalTitle,
} from "@/components/modal-shell";
import DescriptionEditor from "@/components/description-editor";

export type AttachmentCheckStatus = "queued" | "checking" | "done" | "missing" | "still-pending";

export interface AttachmentCheck {
  id: string;
  fileName: string;
  status: AttachmentCheckStatus;
}

export type ChecksPhase = "idle" | "checking" | "generating" | "preview" | "error";

interface GenerateSummaryModalProps {
  phase: ChecksPhase;
  checks: AttachmentCheck[];
  preview: string | null;
  onPreviewChange: (value: string) => void;
  error: string | null;
  /** Stop waiting on attachment summaries and generate now. */
  onGenerateAnyway: () => void;
  onCancel: () => void;
  onApply: () => void;
}

const SUBTITLE: Record<ChecksPhase, string> = {
  checking: "Checking which attachment summaries are ready…",
  generating: "AI is analyzing the item and its attachments…",
  preview: "Review and apply the generated summary.",
  error: "Something went wrong.",
  idle: "Review and apply the generated summary.",
};

const CHECK_LABEL: Record<AttachmentCheckStatus, string> = {
  done: "Summary ready",
  checking: "Checking…",
  "still-pending": "Writing summary…",
  missing: "No summary",
  queued: "Queued",
};

function Spinner({ className, color }: { className: string; color: string }) {
  return (
    <svg className={`${className} animate-spin`} fill="none" viewBox="0 0 24 24" style={{ color }}>
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  );
}

function CheckIcon({ status }: { status: AttachmentCheckStatus }) {
  if (status === "done") {
    return (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" style={{ color: "#059669" }}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
      </svg>
    );
  }
  if (status === "checking") return <Spinner className="w-4 h-4" color="var(--primary-500)" />;
  if (status === "still-pending") return <Spinner className="w-4 h-4" color="var(--text-muted)" />;
  if (status === "missing") {
    return (
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" style={{ color: "var(--text-muted)" }}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m0 3.75h.008v.008H12v-.008zM9.401 4.106l-7.203 12.46c-.755 1.31.193 2.934 1.706 2.934h14.4c1.513 0 2.461-1.624 1.705-2.934L14.4 4.106c-.756-1.31-2.643-1.31-3.4 0z" />
      </svg>
    );
  }
  return <span className="w-2 h-2 rounded-full" style={{ background: "var(--border)" }} />;
}

/** Drives the AI item-summary flow: attachment readiness checks, then preview. */
export default function GenerateSummaryModal({
  phase,
  checks,
  preview,
  onPreviewChange,
  error,
  onGenerateAnyway,
  onCancel,
  onApply,
}: GenerateSummaryModalProps) {
  return (
    <ModalShell mobileFullscreen>
      <ModalHeader>
        <div className="flex items-center gap-3">
          <ModalSparkleIcon />
          <ModalTitle>Generate Summary</ModalTitle>
        </div>
        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          {phase === "checking" && checks.length === 0 ? "Preparing to generate summary…" : SUBTITLE[phase]}
        </p>
      </ModalHeader>

      <ModalBody>
        {phase === "checking" &&
          (checks.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-4 py-8">
              <BoardDriveLoader size={48} className="text-[var(--primary-700)]" />
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {checks.map((c) => (
                <li
                  key={c.id}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg"
                  style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
                >
                  <span className="w-5 h-5 shrink-0 flex items-center justify-center">
                    <CheckIcon status={c.status} />
                  </span>
                  <span className="flex-1 truncate" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                    {c.fileName}
                  </span>
                  <span className="shrink-0 hidden sm:inline" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                    {CHECK_LABEL[c.status]}
                  </span>
                </li>
              ))}
            </ul>
          ))}

        {phase === "generating" && (
          <div className="flex flex-col items-center justify-center gap-4 py-8">
            <BoardDriveLoader size={48} className="text-[var(--primary-700)]" />
            <p className="font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Generating summary…
            </p>
          </div>
        )}

        {phase === "preview" && preview !== null && (
          <div>
            <label className="block font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Generated summary
            </label>
            <DescriptionEditor
              value={preview}
              onChange={onPreviewChange}
              minHeight="7rem"
              // ModalShell's mobileFullscreen already takes over the full
              // viewport on mobile — a second, nested fullscreen dialog on
              // tap would be redundant.
              disableMobileAutoFullscreen
            />
          </div>
        )}

        {phase === "error" && (
          <div className="flex flex-col items-center justify-center gap-3 py-8">
            <p style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>
              {error ?? "Could not generate a summary."}
            </p>
          </div>
        )}
      </ModalBody>

      <ModalFooter className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          {phase === "checking" && (
            <button
              onClick={onGenerateAnyway}
              className="bd-border px-4 py-2.5 rounded-lg font-medium transition-colors"
              style={{ background: "var(--surface)", color: "var(--text-muted)", fontSize: "0.875rem" }}
            >
              Generate anyway
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={onCancel}
            className="px-5 py-2.5 rounded-lg font-medium transition-colors"
            style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
          >
            Cancel
          </button>
          {phase === "preview" && preview !== null && (
            <button
              onClick={onApply}
              className="px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
              style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
            >
              Apply Summary
            </button>
          )}
        </div>
      </ModalFooter>
    </ModalShell>
  );
}
