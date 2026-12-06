"use client";

import { useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

export interface AttachmentConsent {
  isPrivate: boolean;
  aiConsent: boolean;
  declinedDescription?: string;
}

interface AiConsentModalProps {
  fileNames: string[];
  /** True when the parent section or item is closed-session. */
  parentIsPrivate: boolean;
  /** Whether this user may authorize AI on closed-session content. */
  canOverride: boolean;
  /**
   * When false, hides the "describe this file in a sentence" field.
   * Defaults to true whenever AI consent is declined.
   */
  allowDeclinedDescription?: boolean;
  /** Initial value of the Private attachment checkbox. Defaults to true. */
  defaultPrivate?: boolean;
  onConfirm: (consent: AttachmentConsent) => void;
  onCancel: () => void;
}

/**
 * Asks for the two attachment decisions BEFORE anything is uploaded.
 *
 * Ordering is the whole point. Previously the file uploaded, the AI read it,
 * and only then did the UI ask whether it was private — so the user was shown
 * an AI-generated description of a document and then asked whether that
 * document was sensitive. A send cannot be undone, so the question has to come
 * first.
 *
 * The two questions are independent by design: plenty of attachments are
 * private for optics rather than because they contain student data, and some
 * material in a routine public section is genuinely sensitive.
 */
export default function AiConsentModal({
  fileNames,
  parentIsPrivate,
  canOverride,
  allowDeclinedDescription = true,
  defaultPrivate = true,
  onConfirm,
  onCancel,
}: AiConsentModalProps) {
  // Fail-safe default is private. Hosts that already know the context
  // (Description toolbar → public, Private note toolbar → private) pass
  // defaultPrivate so the checkbox matches the field the user is in.
  const [isPrivate, setIsPrivate] = useState(defaultPrivate);
  const [aiConsent, setAiConsent] = useState(false);
  const [overrideAcknowledged, setOverrideAcknowledged] = useState(false);
  const [description, setDescription] = useState("");

  const aiLocked = parentIsPrivate && !overrideAcknowledged;
  const effectiveConsent = aiLocked ? false : aiConsent;
  // Shown when AI is declined. Optional: blank falls back to the file's own
  // name, redacted.
  const showDescription = allowDeclinedDescription && !effectiveConsent;
  const canSubmit = true;

  const label = fileNames.length === 1 ? fileNames[0] : `${fileNames.length} files`;

  return (
    // A real nested Radix Dialog (open is always true — this component's
    // presence in the tree IS its open state, controlled by the parent) so
    // the outer composer/wizard Dialog's focus trap recognizes it as
    // "inside" instead of yanking focus back to whatever was last focused
    // there. Radix's own Content already supplies role="dialog"/aria-modal.
    <DialogPrimitive.Root open onOpenChange={(v) => { if (!v) onCancel(); }}>
      <DialogPrimitive.Portal>
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.45)" }}
    >
      <DialogPrimitive.Content
        className="w-full max-w-lg rounded-xl p-6 max-h-[90vh] overflow-y-auto outline-none"
        style={{ background: "var(--card)", border: "1px solid var(--border)" }}
      >
        <DialogPrimitive.Title asChild>
          <h2
            className="font-semibold mb-1"
            style={{ color: "var(--primary-900)", fontSize: "1.125rem" }}
          >
            Before uploading
          </h2>
        </DialogPrimitive.Title>
        <p className="mb-5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          {label}
        </p>

        <label className="flex items-start gap-3 mb-4 cursor-pointer">
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(e) => setIsPrivate(e.target.checked)}
            style={{ accentColor: "var(--primary-600)", marginTop: "0.2rem" }}
          />
          <span>
            <span style={{ color: "var(--text)", fontSize: "0.9375rem", fontWeight: 500 }}>
              Private attachment
            </span>
            <span className="block" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
              Hidden from the public agenda. Controls who can see it — not whether AI reads it.
            </span>
          </span>
        </label>

        <label
          className="flex items-start gap-3 mb-2"
          style={{ cursor: aiLocked ? "not-allowed" : "pointer", opacity: aiLocked ? 0.55 : 1 }}
        >
          <input
            type="checkbox"
            checked={effectiveConsent}
            disabled={aiLocked}
            onChange={(e) => setAiConsent(e.target.checked)}
            style={{ accentColor: "var(--primary-600)", marginTop: "0.2rem" }}
          />
          <span>
            <span style={{ color: "var(--text)", fontSize: "0.9375rem", fontWeight: 500 }}>
              Send to AI after removing personal information
            </span>
            <span className="block" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
              Generates a title and summary. The file&rsquo;s text is scanned and personal
              information removed first. If unchecked, the file&rsquo;s contents are never sent.
            </span>
          </span>
        </label>

        {parentIsPrivate && (
          <div
            className="rounded-lg p-3 mb-4 mt-2"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <p style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
              This is a private section, so AI file review is off by default.
            </p>
            {canOverride && (
              <label className="flex items-start gap-2 mt-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideAcknowledged}
                  onChange={(e) => {
                    setOverrideAcknowledged(e.target.checked);
                    if (e.target.checked) setAiConsent(true);
                  }}
                  style={{ accentColor: "var(--danger)", marginTop: "0.2rem" }}
                />
                <span style={{ color: "var(--text)", fontSize: "0.8125rem" }}>
                  Allow AI processing anyway. Use only when this file contains no student
                  information. This is recorded against your account.
                </span>
              </label>
            )}
          </div>
        )}

        {showDescription && (
          <div className="mb-5 mt-3">
            <label
              className="block mb-1"
              style={{ color: "var(--text)", fontSize: "0.875rem", fontWeight: 500 }}
            >
              Describe this file in a sentence{" "}
              <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>(optional)</span>
            </label>
            <p className="mb-2" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
              Used to name and describe the file. Personal information is removed from what you
              write, and then <strong style={{ fontWeight: 600 }}>this sentence only</strong> — never
              the file — is sent to AI to turn into a title. Avoid names and identifying details.
              Leave blank to skip AI entirely and name the file from its own name.
            </p>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={300}
              className="w-full rounded-lg px-3 py-2"
              style={{
                border: "1px solid var(--border)",
                background: "var(--surface)",
                color: "var(--text)",
                fontSize: "0.9375rem",
              }}
              placeholder="e.g. Quarterly transportation route cost report"
            />
          </div>
        )}

        <div className="flex justify-end gap-2 mt-6">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-4 py-2"
            style={{ border: "1px solid var(--border)", color: "var(--text)", fontSize: "0.875rem" }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() =>
              onConfirm({
                isPrivate,
                aiConsent: effectiveConsent,
                declinedDescription:
                  showDescription && description.trim() ? description.trim() : undefined,
              })
            }
            className="rounded-lg px-4 py-2"
            style={{
              background: canSubmit ? "var(--primary-700)" : "var(--border)",
              color: canSubmit ? "#fff" : "var(--text-muted)",
              fontSize: "0.9375rem",
              cursor: canSubmit ? "pointer" : "not-allowed",
            }}
          >
            Upload
          </button>
        </div>
      </DialogPrimitive.Content>
    </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
