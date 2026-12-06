"use client";

/**
 * The visible half of a Drive folder setup run — three steps, and the three
 * endings that need different advice.
 *
 * Presentational only: everything it renders comes from `useDriveFolderSetup`.
 * Split from the dialog that used to own both so the run can also render
 * inline inside the Connect Google Drive modal, which is already a dialog.
 *
 * The endings are the reason this is not a generic status list:
 *
 *  - **needs-share** shows the address, a copy button and a link to the
 *    folder. This is an admin about to paste a 50-character service-account
 *    address into Drive's share dialog, and re-typing it is how setup fails in
 *    a way that looks like a permissions problem.
 *  - **not-empty** gets the same warm treatment deliberately WITHOUT the
 *    address: here the address is not the fix, and showing it would send an
 *    admin off to grant a permission that would not help. The link goes to the
 *    folder they chose, which is next to where the new one belongs.
 *  - anything else is a sentence, because there is nothing specific to offer.
 */

import type { DriveFolderSetupState, SetupTarget } from "./use-drive-folder-setup";

export default function DriveFolderSetupSteps({
  state,
  target,
  onClose,
  closeLabel = "Close",
  doneLabel = "Done",
  hideResultLink = false,
}: {
  state: DriveFolderSetupState;
  target: SetupTarget;
  onClose: () => void;
  closeLabel?: string;
  doneLabel?: string;
  /**
   * Drop the "View test file" link on success. Set by `DriveConnectModal`,
   * whose checklist is deliberately theatrical — it appears only once the real
   * run has already finished, played out behind an explainer video — and a
   * link into the raw probe file Drive received does not belong on a receipt.
   * Every other caller keeps it: DriveFolderSetupModal and a "Test connection"
   * re-check both show the checklist live, where that link is a legitimate way
   * to go verify the write actually landed.
   */
  hideResultLink?: boolean;
}) {
  const { phase, shareOk, error } = state;

  // A re-check runs the write test alone, so it shows the one row it runs.
  // Rendering the other two as skipped would say a district's connected folder
  // had not been shared or saved, which is the opposite of true.
  if (target.recheck) {
    return (
      <>
        <div className="space-y-3 mt-1 mb-1">
          <StepRow
            label="Checking everything…"
            state={error ? "error" : phase === "done" ? "done" : "active"}
          />
        </div>
        <Outcome
          state={state}
          target={target}
          onClose={onClose}
          closeLabel={closeLabel}
          doneLabel={doneLabel}
          hideResultLink={hideResultLink}
        />
      </>
    );
  }

  return (
    <>
      <div className="space-y-3 mt-1 mb-1">
        <StepRow
          label="Sharing with BoardDrive…"
          state={
            error?.kind === "not-empty"
              ? "error"
              : phase === "sharing"
                ? "active"
                : shareOk
                  ? "done"
                  : "skipped"
          }
        />
        <StepRow
          label="Syncing with BoardDrive…"
          state={
            error && phase === "saving"
              ? "error"
              : phase === "sharing"
                ? "pending"
                : phase === "saving"
                  ? "active"
                  : "done"
          }
        />
        <StepRow
          label="Checking everything…"
          state={
            error && phase === "testing"
              ? "error"
              : phase === "sharing" || phase === "saving"
                ? "pending"
                : phase === "testing"
                  ? "active"
                  : "done"
          }
        />
      </div>

      <Outcome
        state={state}
        target={target}
        onClose={onClose}
        closeLabel={closeLabel}
        doneLabel={doneLabel}
        hideResultLink={hideResultLink}
      />
    </>
  );
}

/**
 * How the run ended — the three endings that need different advice, shared by
 * the full setup and the write-test-only re-check.
 */
function Outcome({
  state,
  target,
  onClose,
  closeLabel,
  doneLabel,
  hideResultLink,
}: {
  state: DriveFolderSetupState;
  target: SetupTarget;
  onClose: () => void;
  closeLabel: string;
  doneLabel: string;
  hideResultLink: boolean;
}) {
  const { phase, error, result, shareEmail, emailCopied, copyEmail, retry } = state;
  return (
    <>
    {error && (
      <div className="mt-4">
        {error.kind === "needs-share" ? (
          <div
            className="rounded-xl p-4"
            style={{ background: "var(--surface-warm, #fffbeb)", border: "1px solid #fde68a" }}
          >
            <p style={{ color: "#78350f", fontSize: "0.875rem" }} className="mb-3">
              {error.message}
            </p>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 px-3 py-2 rounded-lg font-mono truncate"
                style={{ fontSize: "0.8125rem", background: "white", border: "1px solid #fde68a", color: "var(--text)" }}
              >
                {shareEmail ?? "(loading…)"}
              </code>
              <button
                type="button"
                onClick={copyEmail}
                disabled={!shareEmail}
                className="px-3 py-2 rounded-lg font-medium transition-all disabled:opacity-40 shrink-0"
                style={{
                  background: emailCopied ? "var(--success-bg, #dcfce7)" : "white",
                  color: emailCopied ? "var(--success, #16a34a)" : "var(--primary-900)",
                  border: "1px solid #fde68a",
                  fontSize: "0.875rem",
                }}
              >
                {emailCopied ? "Copied ✓" : "Copy"}
              </button>
            </div>
            {target.folderId && (
              <a
                href={`https://drive.google.com/drive/folders/${target.folderId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-block underline"
                style={{ color: "#92400e", fontSize: "0.8125rem" }}
              >
                Open the folder in Drive →
              </a>
            )}
          </div>
        ) : error.kind === "not-empty" ? (
          <div
            className="rounded-xl p-4"
            style={{ background: "var(--surface-warm, #fffbeb)", border: "1px solid #fde68a" }}
          >
            <p style={{ color: "#78350f", fontSize: "0.875rem" }}>{error.message}</p>
            {target.folderId && (
              <a
                href={`https://drive.google.com/drive/folders/${target.folderId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-block underline"
                style={{ color: "#92400e", fontSize: "0.8125rem" }}
              >
                Open the folder in Drive →
              </a>
            )}
          </div>
        ) : (
          <p style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{error.message}</p>
        )}
        <div className="mt-4 flex gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg font-medium"
            style={{ border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: "0.875rem" }}
          >
            {closeLabel}
          </button>
          <button
            type="button"
            onClick={retry}
            className="px-4 py-2 rounded-lg font-semibold"
            style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
          >
            Try again
          </button>
        </div>
      </div>
    )}

    {!error && phase === "done" && result && (
      <div className="mt-4">
        <p style={{ color: "var(--success)", fontSize: "0.875rem" }}>{result.message}</p>
        <div className="mt-4 flex gap-2 justify-end">
          {result.link && !hideResultLink && (
            <a
              href={result.link}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-lg font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: "0.875rem" }}
            >
              View test file
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg font-semibold"
            style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
          >
            {doneLabel}
          </button>
        </div>
      </div>
    )}
    </>
  );
}

function StepRow({ label, state }: { label: string; state: "pending" | "active" | "done" | "error" | "skipped" }) {
  return (
    <div className="flex items-center gap-3">
      <span
        className="flex items-center justify-center rounded-full shrink-0"
        style={{
          width: 22,
          height: 22,
          background: state === "done" ? "var(--success-bg)" : state === "error" ? "#fef2f2" : "var(--surface)",
          border: state === "active" ? "2px solid var(--primary-600)" : "1px solid var(--border)",
        }}
      >
        {state === "done" && (
          <svg className="w-3.5 h-3.5" fill="none" stroke="var(--success)" viewBox="0 0 24 24" strokeWidth="3">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
        )}
        {state === "error" && <span style={{ color: "var(--danger)", fontSize: "0.75rem", fontWeight: 700 }}>!</span>}
        {state === "skipped" && (
          <span style={{ width: 6, height: 6, borderRadius: "9999px", background: "var(--text-light)", display: "block" }} />
        )}
        {state === "active" && (
          <span
            className="animate-spin"
            style={{ width: 10, height: 10, borderRadius: "9999px", border: "2px solid var(--primary-600)", borderTopColor: "transparent", display: "block" }}
          />
        )}
      </span>
      <span style={{ fontSize: "0.9375rem", color: state === "pending" ? "var(--text-light)" : "var(--text)" }}>
        {label}
      </span>
    </div>
  );
}
