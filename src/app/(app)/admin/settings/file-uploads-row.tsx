"use client";

import type { ReactNode } from "react";
import { Link, Upload } from "lucide-react";
import { AutosaveCue } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";

const UPLOAD_OPTIONS: {
  value: boolean;
  label: string;
  description: string;
  icon: "upload" | "link";
}[] = [
  {
    value: true,
    label: "File uploads",
    description: "Attach files to agenda items.",
    icon: "upload",
  },
  {
    value: false,
    label: "Links only",
    description:
      "Staff can add links to documents that live elsewhere. File uploads and Drive sync stay off.",
    icon: "link",
  },
];

/**
 * Attachment mode on the Files tile. Owns `driveUploadsEnabled`.
 * `syncSection` (Google Drive sync) stays visible; it grays out on Links only.
 */
export default function FileUploadsRow({
  initialSettings,
  syncSection,
}: {
  initialSettings: Record<string, string> | null;
  /** Google Drive sync (or similar) — grayed when Links only is selected. */
  syncSection?: ReactNode;
}) {
  const { value, commit, saving, status, error } = useOwnedSettings(initialSettings, (d) => ({
    driveUploadsEnabled: (d ?? {}).driveUploadsEnabled !== "false",
  }));
  const syncLocked = !value.driveUploadsEnabled;

  return (
    <>
      <div data-setting="driveUploadsEnabled">
        <div className="flex items-center gap-3 font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
          Attachments
          <AutosaveCue status={status} />
        </div>
        <div role="radiogroup" aria-label="Attachments" className="grid gap-4 sm:grid-cols-2">
          {UPLOAD_OPTIONS.map((opt) => {
            const selected = value.driveUploadsEnabled === opt.value;
            return (
              <label
                key={String(opt.value)}
                className="block cursor-pointer rounded-lg p-4 transition-colors"
                style={{
                  border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                  background: selected ? "var(--primary-50)" : "var(--card)",
                }}
              >
                <div className="flex items-center gap-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                  <input
                    type="radio"
                    name="driveUploadsEnabled"
                    value={String(opt.value)}
                    checked={selected}
                    disabled={saving}
                    onChange={() =>
                      commit({ driveUploadsEnabled: opt.value }, (n) => ({ driveUploadsEnabled: String(n.driveUploadsEnabled) }))
                    }
                  />
                  {opt.label}
                </div>
                <div
                  aria-hidden="true"
                  className="mt-3 flex items-center justify-center rounded-md py-5"
                  style={{ background: "var(--surface)", border: "1px solid var(--border-light)" }}
                >
                  {opt.icon === "upload" ? (
                    <Upload className="w-10 h-10" style={{ color: "var(--primary-700)" }} strokeWidth={1.5} />
                  ) : (
                    <Link className="w-10 h-10" style={{ color: "var(--primary-700)" }} strokeWidth={1.5} />
                  )}
                </div>
                <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                  {opt.description}
                </p>
              </label>
            );
          })}
        </div>
      </div>
      {syncSection ? (
        <div
          aria-disabled={syncLocked || undefined}
          style={
            syncLocked
              ? { opacity: 0.55, pointerEvents: "none", userSelect: "none" }
              : undefined
          }
        >
          {syncSection}
        </div>
      ) : null}
      {error && (
        <p role="alert" className="mt-2" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      )}
    </>
  );
}
