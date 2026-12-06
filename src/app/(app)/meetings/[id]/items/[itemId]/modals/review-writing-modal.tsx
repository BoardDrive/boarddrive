"use client";

import { useEffect, useState } from "react";
import ModalShell, {
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSparkleIcon,
  ModalTitle,
} from "@/components/modal-shell";
import BoardDriveLoader from "@/components/boarddrive-loader";
import RichTextEditor from "@/components/rich-text-editor";
import { InlineDiffEditable } from "@/components/inline-diff-editable";
import { sanitizeDescription } from "@/lib/sanitize-description";

export interface WritingSuggestion {
  field: "title" | "description" | "recommendedAction";
  original: string;
  suggestion: string;
  reason: string;
}

type FieldKey = WritingSuggestion["field"];

const FIELD_LABELS: Record<FieldKey, string> = {
  title: "Title",
  description: "Description",
  recommendedAction: "Recommended Action",
};
const FIELD_ORDER: FieldKey[] = ["title", "description", "recommendedAction"];

interface ReviewRow {
  field: FieldKey;
  current: string;
  suggestion: string;
  reason: string;
}

/**
 * The AI always returns one "Rewrite:" entry per non-empty field, plus zero
 * or more individual spelling/grammar corrections tagged with the same
 * field (see the writing_review prompt). One row per field, not one row per
 * suggestion: a rewrite replaces the whole field outright, so it wins when
 * present; otherwise the individual corrections are folded onto the current
 * text one at a time to build the field's single suggested value. A field
 * with nothing left to change (the AI's own "No changes needed" rewrites,
 * or corrections that round-trip back to the original) is dropped rather
 * than shown as a no-op row.
 */
function buildRows(suggestions: WritingSuggestion[], currentValues: Record<FieldKey, string>): ReviewRow[] {
  const rows: ReviewRow[] = [];
  for (const field of FIELD_ORDER) {
    const current = currentValues[field] ?? "";
    if (!current) continue;
    const fieldSuggestions = suggestions.filter((s) => s.field === field);
    const rewrite = fieldSuggestions.find((s) => s.reason.startsWith("Rewrite:"));
    let suggestion: string;
    let reason: string;
    if (rewrite) {
      suggestion = rewrite.suggestion;
      reason = rewrite.reason.replace(/^Rewrite:\s*/, "").trim() || "Suggested rewrite.";
    } else if (fieldSuggestions.length > 0) {
      suggestion = fieldSuggestions.reduce((text, c) => text.replace(c.original, c.suggestion), current);
      reason = fieldSuggestions.map((c) => c.reason).join(" ");
    } else {
      continue;
    }
    if (suggestion === current) continue;
    rows.push({ field, current, suggestion, reason });
  }
  return rows;
}

interface ReviewWritingModalProps {
  /** Raw suggestions from the API, or null while the first round is loading. */
  suggestions: WritingSuggestion[] | null;
  /** The round failed. Shown instead of the all-clear, which an empty
   *  `suggestions` would otherwise read as. */
  error?: string | null;
  /** Run the round again after a failure. */
  onRetry?: () => void;
  /** An AI round is still running — show the spinner instead of the table. */
  loading: boolean;
  /** The item's current field values, both to diff against and to fall back
   *  to for any field the AI didn't touch. */
  currentValues: Record<FieldKey, string>;
  /** Called once, with just the fields the user checked (their edited text,
   *  if they edited it) — the caller merges these into its own item state. */
  onApply: (changes: Partial<Record<FieldKey, string>>) => void;
  onClose: () => void;
}

/** Reviews every suggested field at once, side by side, instead of stepping
 *  through them one at a time. */
export default function ReviewWritingModal({
  suggestions,
  error = null,
  onRetry,
  loading,
  currentValues,
  onApply,
  onClose,
}: ReviewWritingModalProps) {
  const rows = suggestions ? buildRows(suggestions, currentValues) : [];

  const [selected, setSelected] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [edited, setEdited] = useState<Partial<Record<FieldKey, string>>>({});

  // Suggestions arrive exactly once per modal lifetime (the parent mounts a
  // fresh instance for each review round), so this only ever fires the one
  // time `suggestions` flips from null to an array.
  useEffect(() => {
    if (!suggestions) return;
    const built = buildRows(suggestions, currentValues);
    setSelected(Object.fromEntries(built.map((r) => [r.field, true])));
    setEdited(Object.fromEntries(built.map((r) => [r.field, r.suggestion])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestions]);

  const selectedCount = rows.filter((r) => selected[r.field]).length;

  const highlightBoxStyle = (isEdited: boolean): React.CSSProperties => ({
    border: "1px solid " + (isEdited ? "var(--border)" : "transparent"),
    borderLeft: isEdited ? "1px solid var(--border)" : "3px solid var(--success)",
    background: isEdited ? "var(--card)" : "var(--success-bg)",
  });

  return (
    <ModalShell size="xl" mobileFullscreen>
      <ModalHeader className="flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <ModalSparkleIcon />
          <ModalTitle className="truncate">Review Writing</ModalTitle>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg transition-colors"
          style={{ color: "var(--text-muted)" }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--surface)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = ""; }}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </ModalHeader>

      <ModalBody>
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-4 py-12">
            <BoardDriveLoader size={48} className="text-[var(--primary-700)]" />
            <p className="font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
              Reviewing writing…
            </p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-3 rounded-lg px-4 py-12 text-center"
            style={{ background: "var(--danger-bg)", color: "var(--danger)" }}
          >
            <p className="font-medium" style={{ fontSize: "0.9375rem" }}>
              The writing review could not be completed, so nothing was checked.
            </p>
            <p style={{ fontSize: "0.875rem" }}>{error}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-12">
            <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" style={{ color: "var(--success)" }}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
            </svg>
            <p className="font-medium" style={{ color: "var(--success)", fontSize: "0.9375rem" }}>
              No issues found — looking good!
            </p>
          </div>
        ) : (
          <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--border-light)" }}>
            <div
              className="grid grid-cols-[1.5rem_1fr_1fr] gap-4 px-3 md:px-4 py-2"
              style={{ background: "var(--surface-container, #f1f4f6)", borderBottom: "1px solid var(--border-light)" }}
            >
              <span />
              <span className="font-bold uppercase" style={{ color: "var(--text-muted)", fontSize: "0.6875rem", letterSpacing: "0.08em" }}>
                Current
              </span>
              <span className="font-bold uppercase" style={{ color: "var(--text-muted)", fontSize: "0.6875rem", letterSpacing: "0.08em" }}>
                Suggested
              </span>
            </div>

            {rows.map((row, i) => {
              const isChecked = selected[row.field] ?? false;
              const value = edited[row.field] ?? row.suggestion;
              const isEdited = value !== row.suggestion;
              return (
                <div
                  key={row.field}
                  className="grid grid-cols-[1.5rem_1fr_1fr] gap-4 px-3 md:px-4 py-3"
                  style={i < rows.length - 1 ? { borderBottom: "1px solid var(--border-light)" } : undefined}
                >
                  <button
                    type="button"
                    aria-pressed={isChecked}
                    onClick={() => setSelected((s) => ({ ...s, [row.field]: !s[row.field] }))}
                    className="mt-0.5 flex h-5 w-5 items-center justify-center rounded-full transition-colors"
                    style={{
                      background: isChecked ? "var(--primary-900)" : "transparent",
                      border: isChecked ? "none" : "1.5px solid var(--border)",
                    }}
                    title={isChecked ? "Deselect" : "Select"}
                  >
                    {isChecked && (
                      <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                      </svg>
                    )}
                  </button>

                  <div>
                    <span className="font-bold uppercase block mb-1" style={{ color: "var(--text-muted)", fontSize: "0.625rem", letterSpacing: "0.06em" }}>
                      {FIELD_LABELS[row.field]}
                    </span>
                    {row.field === "description" ? (
                      <div
                        className="prose prose-sm max-w-none"
                        style={{ color: "var(--text)", fontSize: "0.9375rem" }}
                        dangerouslySetInnerHTML={{ __html: sanitizeDescription(row.current) }}
                      />
                    ) : (
                      <p className="leading-relaxed" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                        {row.current}
                      </p>
                    )}
                  </div>

                  <div>
                    {row.field === "description" ? (
                      <div className="rounded-lg overflow-hidden transition-colors" style={highlightBoxStyle(isEdited)}>
                        <RichTextEditor
                          content={value}
                          onChange={(next) => setEdited((s) => ({ ...s, description: next }))}
                          features="full"
                          links
                          bare
                          // ModalShell's mobileFullscreen already takes over
                          // the full viewport on mobile — a second, nested
                          // fullscreen dialog on tap would be redundant.
                          disableMobileAutoFullscreen
                        />
                      </div>
                    ) : (
                      <InlineDiffEditable
                        current={row.current}
                        original={row.suggestion}
                        onChange={(next) => setEdited((s) => ({ ...s, [row.field]: next }))}
                        className="w-full rounded-md px-2.5 py-1.5 leading-relaxed outline-none transition-colors"
                        style={{
                          fontSize: "0.9375rem",
                          color: "var(--text)",
                          border: "1px solid " + (isEdited ? "var(--border)" : "transparent"),
                          borderLeft: isEdited ? "1px solid var(--border)" : "3px solid var(--success)",
                          background: isEdited ? "var(--card)" : "var(--success-bg)",
                          minHeight: "1.5em",
                        }}
                      />
                    )}
                    <p className="mt-1.5 italic" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                      {isEdited ? "Edited from the AI's suggestion." : row.reason}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </ModalBody>

      <ModalFooter className="flex flex-wrap items-center gap-4">
        {!loading && rows.length > 0 ? (
          <>
            <span className="text-sm" style={{ color: "var(--text-muted)" }}>
              {selectedCount} of {rows.length} selected
            </span>
            <button
              type="button"
              className="text-sm font-medium"
              style={{ color: "var(--primary-700)" }}
              onClick={() => setSelected(Object.fromEntries(rows.map((r) => [r.field, true])))}
            >
              Select all
            </button>
            <button
              type="button"
              className="text-sm font-medium"
              style={{ color: "var(--primary-700)" }}
              onClick={() => setSelected(Object.fromEntries(rows.map((r) => [r.field, false])))}
            >
              Select none
            </button>
            <button
              type="button"
              disabled={selectedCount === 0}
              className="ml-auto px-5 py-2 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md disabled:opacity-50"
              style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
              onClick={() => {
                const changes: Partial<Record<FieldKey, string>> = {};
                for (const row of rows) {
                  if (selected[row.field]) changes[row.field] = edited[row.field] ?? row.suggestion;
                }
                onApply(changes);
              }}
            >
              Apply selected ({selectedCount})
            </button>
          </>
        ) : (
          <>
            {!loading && error && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="ml-auto px-5 py-2 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
                style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
              >
                Try again
              </button>
            )}
          <button
            onClick={onClose}
            className={`${error && onRetry ? "" : "ml-auto "}px-5 py-2 rounded-lg font-medium transition-colors`}
            style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
          >
            Done
          </button>
          </>
        )}
      </ModalFooter>
    </ModalShell>
  );
}
