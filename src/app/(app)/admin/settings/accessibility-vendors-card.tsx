"use client";

import { useRole } from "@/lib/role-context";
import { FadeIn } from "@/components/fade-in";
import { DOCACCESS_SETTING_KEY, docAccessSettingEnabled } from "@/lib/docaccess";
import { AutosaveCue, TileSaveButton } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";
import { effectiveArchiveMode, PUBLIC_ARCHIVE_MODE_KEY, storedArchiveMode } from "@/lib/public-archive";

function derive(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    // Read for the gate only — this tile never writes the archive mode.
    // Raw rows, resolved with the plan below (storedArchiveMode).
    archiveMode: data ? (d[PUBLIC_ARCHIVE_MODE_KEY] ?? null) : null,
    legacyHide: data ? (d.hideFromPublic ?? null) : "false",
    docAccessEnabled: docAccessSettingEnabled(d[DOCACCESS_SETTING_KEY]),
  };
}

/**
 * Accessibility vendor integrations on Meeting Tools. Owns DocAccess only.
 */
export default function AccessibilityVendorsCard({
  initialSettings,
  delay = 0.2,
}: {
  initialSettings: Record<string, string> | null;
  delay?: number;
}) {
  const { plan } = useRole();
  const { value: v, commit, save, saving, status, error } = useOwnedSettings(initialSettings, derive);
  // DocAccess annotates attachment rows on the public agenda page, which
  // exists for anonymous visitors only under the full portal.
  const archiveHidden =
    effectiveArchiveMode(storedArchiveMode(v.archiveMode, v.legacyHide, plan), plan) !== "full";
  const on = v.docAccessEnabled && !archiveHidden;

  const body = (next: typeof v) => ({
    [DOCACCESS_SETTING_KEY]: String(next.docAccessEnabled),
  });

  // Shows the change at once, undoes it if the write fails.
  const update = (patch: Partial<typeof v>) => commit({ ...v, ...patch }, body);

  return (
    <FadeIn
      delay={delay}
      data-tour="settings-accessibility-vendors"
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5">
        <h2
          className="font-semibold tracking-widest uppercase"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Accessibility Vendors
        </h2>
        <div className="flex items-center">
          <AutosaveCue status={status} />
          <TileSaveButton onSave={() => save(body(v))} />
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-4" style={{ fontSize: "0.875rem", color: "var(--danger)" }}>
          {error}
        </p>
      )}
      <div data-setting="docAccessEnabled" className="flex items-center gap-4">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={archiveHidden || saving}
          aria-busy={saving || undefined}
          onClick={async () => {
            if (archiveHidden) return;
            await update({ docAccessEnabled: !v.docAccessEnabled });
          }}
          className="relative shrink-0 flex items-center rounded-full transition-colors"
          style={{
            background: on ? "#16a34a" : "var(--border)",
            width: "2.75rem",
            height: "1.5rem",
            padding: "0 0.1875rem",
            cursor: archiveHidden ? "not-allowed" : saving ? "progress" : "pointer",
            opacity: archiveHidden ? 0.6 : 1,
          }}
        >
          <span
            className="absolute w-[1.125rem] h-[1.125rem] rounded-full bg-white shadow transition-all"
            style={{ left: on ? "calc(100% - 1.3125rem)" : "0.1875rem" }}
          />
        </button>
        <div style={{ opacity: archiveHidden ? 0.6 : 1 }}>
          <span style={{ fontSize: "0.9375rem", color: "var(--text-muted)" }}>
            DocAccess accessible PDFs
          </span>
          <p className="mt-0.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
            {archiveHidden ? (
              <>
                Available only with the <strong>full public portal</strong> — DocAccess downloads each
                public file from the agenda page without signing in.
              </>
            ) : (
              <>
                Requires a separate account with DocAccess. If you have a paid account with DocAccess
                and your BoardDrive URL is listed with them, you can switch this on.
              </>
            )}
          </p>
        </div>
      </div>
    </FadeIn>
  );
}
