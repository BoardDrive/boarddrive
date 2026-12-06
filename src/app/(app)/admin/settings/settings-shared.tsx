"use client";

import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { AnimatedSaveButton } from "@/components/animated-save-button";
import type { SaveOutcome } from "@/lib/save-outcome";
import type { AutosaveStatus } from "./use-owned-settings";
import { ProBadge } from "@/components/pro-badge";
import { isFeatureName, planMaySwitch } from "@/lib/features";

// Confirmation Save button for tiles that also autosave on blur. Same control
// as the item-editor footer Save — floppy tilts on hover, spinner while
// writing, check on success — so a click still reassures even when blur
// already persisted the field.
// `onSave` reports failure by throwing or resolving `false` (see settleSave).
export function TileSaveButton({ onSave }: { onSave: () => SaveOutcome | Promise<SaveOutcome> }) {
  return <AnimatedSaveButton onClick={onSave} />;
}

/**
 * The "Saving… / Saved / Save failed" cue for a tile that autosaves on a switch,
 * radio or select. Same wording and colours as the corner indicator on the
 * Meeting and AI Tools pages; it takes no room while idle (an aria-live region
 * the screen reader hears change). A failed save also reverts the control, so
 * say so.
 */
export function AutosaveCue({ status }: { status: AutosaveStatus }) {
  const text =
    status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status === "error" ? "Save failed, change undone" : "";
  return (
    <span
      role="status"
      aria-live="polite"
      style={{
        fontSize: "0.875rem",
        // Takes no room while idle, so the header looks as it did at rest.
        marginRight: text ? "0.75rem" : 0,
        color: status === "saved" ? "var(--success)" : status === "error" ? "var(--danger)" : "var(--text-light)",
      }}
    >
      {text}
    </span>
  );
}

export type ToolRow = {
  label: string;
  description: string;
  key: string;
  value: boolean;
  /** Optional mark shown beside the label (e.g. Tools-menu glyph). */
  icon?: ReactNode;
};

// Shared toggle-row renderer for the Pro-gated capability switches on the
// settings pages. `locked` comes straight from the capability registry
// rather than a hand-maintained list, so the badge here and the 403 on the
// route can never disagree about what is Pro-only.
export function renderToolRow(
  { label, description, key, value, icon }: ToolRow,
  plan: string | null | undefined,
  onToggle: (key: string, next: boolean) => void | Promise<unknown>,
  /** When false, skip the per-row Pro badge (e.g. the page title already carries one). */
  opts?: {
    showProBadge?: boolean;
    /** True while a save is in flight: the switch stops taking clicks so two flips cannot race. */
    busy?: boolean;
  }
) {
  // FREE's trial tools are switchable on FREE (planMaySwitch) — they then run
  // on the district's released meeting only.
  const locked = isFeatureName(key) && !planMaySwitch(key, plan);
  const on = value && !locked;
  const showProBadge = opts?.showProBadge !== false;
  const busy = opts?.busy === true;
  return (
    // `data-setting` is the anchor the settings search scrolls to — every
    // toggle row gets one here rather than per-page.
    <div key={key} data-setting={key} className="flex items-center gap-4">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={locked || busy}
        aria-busy={busy || undefined}
        onClick={() => onToggle(key, !value)}
        className="relative shrink-0 flex items-center rounded-full transition-colors"
        style={{
          background: on ? "#16a34a" : "var(--border)",
          width: "2.75rem",
          height: "1.5rem",
          padding: "0 0.1875rem",
          cursor: locked ? "not-allowed" : busy ? "progress" : "pointer",
          opacity: locked ? 0.6 : 1,
        }}
      >
        <span
          className="absolute w-[1.125rem] h-[1.125rem] rounded-full bg-white shadow transition-all"
          style={{ left: on ? "calc(100% - 1.3125rem)" : "0.1875rem" }}
        />
      </button>
      <div className="flex items-start gap-2.5 min-w-0">
        {icon ? (
          <span className="shrink-0 self-center" style={{ color: "var(--text-muted)" }}>
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <span className="flex items-center gap-1.5" style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
            {label}
            {showProBadge && locked && <ProBadge />}
          </span>
          <p className="mt-0.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>{description}</p>
        </div>
      </div>
    </div>
  );
}

/** One line of a diagram: how far it is indented, how long, and whether it is a title. */
export type SketchLine = { indent: number; width: number; title?: boolean; prefix?: string };

/** A miniature page: bold bars are titles, light bars are text. Decorative. */
export function ExportSketch({ lines }: { lines: SketchLine[] }) {
  return (
    <div
      aria-hidden="true"
      className="rounded-md px-3 py-3 space-y-1.5"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
    >
      {lines.map((l, i) => (
        <div
          key={i}
          className="flex items-center gap-1.5"
          style={{ paddingLeft: `${l.indent * 16}px`, minHeight: "0.5rem" }}
        >
          {l.prefix && (
            <span
              className="font-semibold"
              style={{ fontSize: "0.625rem", lineHeight: 1, color: "var(--text-muted)", width: "0.875rem" }}
            >
              {l.prefix}
            </span>
          )}
          <span
            className="block rounded-full"
            style={{
              height: l.title ? "0.375rem" : "0.25rem",
              width: `${l.width}%`,
              background: l.title ? "var(--primary-700)" : "var(--border)",
            }}
          />
        </div>
      ))}
    </div>
  );
}

/** Vertical status path: labeled steps joined by a connector. Decorative. */
export function StepSketch({ steps }: { steps: string[] }) {
  return (
    <div
      aria-hidden="true"
      className="rounded-md px-3 py-3"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
    >
      {steps.map((step, i) => (
        <div key={step}>
          <div className="flex items-center gap-2">
            <span
              className="shrink-0 rounded-full"
              style={{
                width: "0.5rem",
                height: "0.5rem",
                background: "var(--primary-700)",
              }}
            />
            <span className="font-medium" style={{ fontSize: "0.8125rem", color: "var(--text)" }}>
              {step}
            </span>
          </div>
          {i < steps.length - 1 ? (
            <div
              className="ml-[3px]"
              style={{ width: "2px", height: "0.875rem", background: "var(--border)" }}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Two motion columns: order shuffles above; pinned last stays C on both. */
export function VotesLastSketch({ variant }: { variant: "pinned" | "rotate" }) {
  const columns =
    variant === "pinned"
      ? [
          { label: "1", rotating: ["Board Member A", "Board Member B", "Board Member C"] },
          { label: "2", rotating: ["Board Member C", "Board Member A", "Board Member B"] },
        ]
      : [
          {
            label: "1",
            rotating: ["Board Member A", "Board Member B", "Board Member C", "Board Member D"],
          },
          {
            label: "2",
            rotating: ["Board Member B", "Board Member D", "Board Member A", "Board Member C"],
          },
        ];
  const iconSize = variant === "pinned" ? "1.5rem" : "2.35rem";

  return (
    <div
      aria-hidden="true"
      className="rounded-md px-2 py-2"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)", minHeight: "5.5rem" }}
    >
      <div className="grid grid-cols-2 gap-2">
        {columns.map((col) => (
          <div key={col.label} className="min-w-0">
            <div
              className="pb-0.5 mb-1"
              style={{ borderBottom: "1px solid var(--border-light)" }}
            >
              <span style={{ fontSize: "0.5625rem", fontWeight: 600, color: "var(--text-muted)" }}>
                Motion {col.label}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <RefreshCw
                className="shrink-0"
                style={{ width: iconSize, height: iconSize, color: "var(--text-light)" }}
                strokeWidth={1.75}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                {col.rotating.map((name) => (
                  <div
                    key={name}
                    style={{ fontSize: "0.5625rem", lineHeight: 1.25, color: "var(--text-muted)" }}
                  >
                    {name}
                  </div>
                ))}
              </div>
            </div>
            {variant === "pinned" && (
              <div
                className="mt-1 pt-1"
                style={{ borderTop: "1px dashed var(--border)" }}
              >
                <div
                  style={{
                    fontSize: "0.5625rem",
                    lineHeight: 1.25,
                    fontWeight: 600,
                    color: "var(--primary-700)",
                    paddingLeft: `calc(${iconSize} + 0.375rem)`,
                  }}
                >
                  <div>Board Member D</div>
                  <div style={{ fontWeight: 500 }}>Always votes last</div>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Miniature Notes field: toolbar + blank placeholder or seeded sample text. */
export function NotesFieldSketch({ variant }: { variant: "blank" | "seeded" }) {
  return (
    <div
      aria-hidden="true"
      className="rounded-md overflow-hidden"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 py-1.5"
        style={{ borderBottom: "1px solid var(--border-light)" }}
      >
        <span className="font-medium" style={{ fontSize: "0.6875rem", color: "var(--text-muted)" }}>
          Notes
        </span>
        <div className="flex items-center gap-1">
          {["B", "I", "U"].map((tool) => (
            <span
              key={tool}
              className="flex h-5 w-5 items-center justify-center rounded"
              style={{
                fontSize: "0.625rem",
                fontWeight: tool === "B" ? 700 : 500,
                fontStyle: tool === "I" ? "italic" : "normal",
                textDecoration: tool === "U" ? "underline" : "none",
                color: "var(--text-muted)",
                background: "var(--card)",
                border: "1px solid var(--border-light)",
              }}
            >
              {tool}
            </span>
          ))}
        </div>
      </div>
      <div className="px-2.5 py-2.5" style={{ height: "3.75rem" }}>
        {variant === "blank" ? (
          <span style={{ fontSize: "0.75rem", lineHeight: 1.2, color: "var(--text-light)", fontStyle: "italic" }}>
            No notes recorded yet
          </span>
        ) : (
          <span
            className="block"
            style={{ fontSize: "0.75rem", lineHeight: 1.2, color: "var(--text)" }}
          >
            The superintendent will present the results to the board at the meeting.
          </span>
        )}
      </div>
    </div>
  );
}

/** Miniature archive page: meeting tiles when public, lock screen when hidden. */
/**
 * A thumbnail of what an anonymous visitor sees: the full archive
 * (`visible`), tiles with only a PDF download (`pdf`), or a sign-in wall
 * (`hidden`).
 */
export function ArchiveSketch({ variant }: { variant: "visible" | "pdf" | "hidden" }) {
  if (variant === "hidden") {
    return (
      <div
        aria-hidden="true"
        className="flex flex-col items-center rounded-md px-3 py-4 text-center"
        style={{ background: "var(--surface)", border: "1px solid var(--border-light)", minHeight: "7.5rem" }}
      >
        <svg
          className="mb-2"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          style={{ color: "var(--text-light)" }}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"
          />
        </svg>
        <span className="font-semibold mb-1" style={{ fontSize: "0.6875rem", color: "var(--primary-900)" }}>
          Restricted
        </span>
        <span className="mb-2 block rounded-sm" style={{ height: "0.2rem", width: "72%", background: "var(--border)" }} />
        <span className="mb-3 block rounded-sm" style={{ height: "0.2rem", width: "56%", background: "var(--border)" }} />
        <span
          className="rounded px-2.5 py-1 font-semibold"
          style={{ fontSize: "0.625rem", background: "var(--primary-900)", color: "white" }}
        >
          Sign In
        </span>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className="rounded-md px-3 py-3 space-y-2"
      style={{ background: "var(--surface)", border: "1px solid var(--border-light)", minHeight: "7.5rem" }}
    >
      <span className="block font-semibold" style={{ fontSize: "0.6875rem", color: "var(--primary-900)" }}>
        Published Agendas
      </span>
      {[0, 1].map((i) => (
        <div
          key={i}
          className="flex overflow-hidden rounded"
          style={{ border: "1px solid var(--border-light)", background: "var(--card)" }}
        >
          <div
            className="flex w-8 shrink-0 flex-col items-center justify-center py-1.5"
            style={{ background: "var(--primary-200)", color: "var(--primary-900)" }}
          >
            <span style={{ fontSize: "0.5rem", fontWeight: 700, lineHeight: 1 }}>
              {i === 0 ? "OCT" : "SEP"}
            </span>
            <span style={{ fontSize: "0.75rem", fontWeight: 700, lineHeight: 1.1 }}>
              {i === 0 ? "14" : "9"}
            </span>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-1 px-2 py-1.5">
            <span
              className="block rounded-full"
              style={{ height: "0.3rem", width: i === 0 ? "78%" : "64%", background: "var(--primary-700)" }}
            />
            <span className="block rounded-full" style={{ height: "0.2rem", width: "44%", background: "var(--border)" }} />
          </div>
          {variant === "pdf" && (
            <span
              className="mr-1.5 self-center rounded px-1.5 py-0.5 font-semibold"
              style={{ fontSize: "0.5rem", background: "var(--primary-100)", color: "var(--primary-900)" }}
            >
              PDF
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

