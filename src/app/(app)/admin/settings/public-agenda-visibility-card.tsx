"use client";

import { useState } from "react";
import { useRole } from "@/lib/role-context";
import { FadeIn } from "@/components/fade-in";
import {
  MAX_PUBLIC_VIEW_DELAY_DAYS,
  PUBLIC_VIEW_DELAY_OPTIONS,
  isValidDelayHours,
} from "@/lib/public-visibility";
import { AutosaveCue, TileSaveButton, ArchiveSketch } from "./settings-shared";
import { useOwnedSettings } from "./use-owned-settings";
import {
  effectiveArchiveMode,
  legacyHideFromPublicFor,
  maxArchiveMode,
  PUBLIC_ARCHIVE_MODE_KEY,
  storedArchiveMode,
  type PublicArchiveMode,
} from "@/lib/public-archive";

function derive(data: Record<string, string> | null) {
  const d = data ?? {};
  return {
    // The raw stored rows. Resolved below with the plan (storedArchiveMode),
    // exactly as getPublicArchiveMode() does: unset means HIDDEN, a district
    // that never saved the three-way setting reads its old yes/no switch, and
    // LITE stays hidden. Null while loading.
    archiveMode: data ? (d[PUBLIC_ARCHIVE_MODE_KEY] ?? null) : null,
    legacyHide: data ? (d.hideFromPublic ?? null) : "false",
    publicViewDelayHours:
      /^\d+$/.test(d.publicViewDelayHours ?? "") && isValidDelayHours(Number(d.publicViewDelayHours))
        ? d.publicViewDelayHours!
        : "0",
  };
}

const VISIBILITY_OPTIONS: {
  value: PublicArchiveMode;
  label: string;
  description: string;
  sketch: "visible" | "pdf" | "hidden";
}[] = [
  {
    value: "full",
    label: "Full public portal",
    description:
      "Anyone can browse published agendas, open public attachments and approved minutes, and search the archive.",
    sketch: "visible",
  },
  {
    value: "pdf",
    label: "Agenda PDFs only",
    description:
      "Visitors see a list of published meetings and can download each agenda as a PDF. Nothing else is public.",
    sketch: "pdf",
  },
  {
    value: "hidden",
    label: "Hidden from the public",
    description: "Only signed-in users can view published agendas. Visitors see an access-restricted message.",
    sketch: "hidden",
  },
];

/**
 * Public Agenda Visibility — owned tile on Meeting Tools. Saves only its own
 * keys so other panels cannot overwrite them with a stale batch.
 *
 * Every save writes the old `hideFromPublic` switch alongside
 * `publicArchiveMode` (legacyHideFromPublicFor), so an older deployment
 * reading this district's database shows no more than the district chose.
 */
export default function PublicAgendaVisibilityCard({
  initialSettings,
  delay = 0.1,
}: {
  initialSettings: Record<string, string> | null;
  delay?: number;
}) {
  const { plan } = useRole();
  // "Full public portal" needs the Public Portal add-on. Without it the option
  // is shown locked, and a stored "full" applies as "pdf" (getPublicArchiveMode
  // caps it on every read, so the stored choice comes back with the add-on).
  const portalAvailable = maxArchiveMode(plan) === "full";
  const { value: v, commit, save, saving, status, error } = useOwnedSettings(initialSettings, derive);

  const chosen = (next: typeof v): PublicArchiveMode =>
    storedArchiveMode(next.archiveMode, next.legacyHide, plan);
  const mode = effectiveArchiveMode(chosen(v), plan);
  const archiveHidden = mode === "hidden";
  const [delayCustom, setDelayCustom] = useState(
    !PUBLIC_VIEW_DELAY_OPTIONS.some((o) => o.value === v.publicViewDelayHours),
  );
  const [delayCustomDays, setDelayCustomDays] = useState(String(Number(v.publicViewDelayHours) / 24));

  const body = (next: typeof v) => ({
    [PUBLIC_ARCHIVE_MODE_KEY]: chosen(next),
    hideFromPublic: legacyHideFromPublicFor(chosen(next)),
    publicViewDelayHours: next.publicViewDelayHours,
  });

  // Shows the change at once, undoes it if the write fails.
  const update = (patch: Partial<typeof v>) => commit({ ...v, ...patch }, body);

  return (
    <FadeIn
      delay={delay}
      data-tour="settings-visibility"
      className="rounded-xl p-6 mb-6"
      style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
    >
      <div className="flex items-center justify-between mb-5">
        <h2
          className="font-semibold tracking-widest uppercase"
          style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
        >
          Public Agenda Visibility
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
      <div
        role="radiogroup"
        aria-label="Public Agenda Visibility"
        className="grid gap-4 sm:grid-cols-3"
      >
        {VISIBILITY_OPTIONS.map((opt) => {
          const selected = mode === opt.value;
          const locked = opt.value === "full" && !portalAvailable;
          return (
            <label
              key={opt.value}
              className="block rounded-lg p-4 transition-colors"
              style={{
                border: `2px solid ${selected ? "var(--primary-500)" : "var(--border-light)"}`,
                background: selected ? "var(--primary-50)" : "var(--card)",
                cursor: locked ? "not-allowed" : "pointer",
                opacity: locked ? 0.6 : 1,
              }}
            >
              <div className="flex items-center gap-2 mb-3 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                <input
                  type="radio"
                  name="publicArchiveMode"
                  value={opt.value}
                  checked={selected}
                  disabled={locked || saving}
                  onChange={async () => {
                    if (locked) return;
                    // Opening the archive from "Immediate" defaults the
                    // release to 48 hours before the meeting; a delay the
                    // district already chose is left alone.
                    if (opt.value !== "hidden" && archiveHidden && v.publicViewDelayHours === "0") {
                      const wasCustom = delayCustom;
                      setDelayCustom(false);
                      if (!(await update({ archiveMode: opt.value, publicViewDelayHours: "48" }))) {
                        setDelayCustom(wasCustom);
                      }
                      return;
                    }
                    await update({ archiveMode: opt.value });
                  }}
                />
                {opt.label}
                {locked && (
                  <span
                    className="ml-auto rounded px-1.5 py-0.5 font-semibold"
                    style={{ fontSize: "0.6875rem", background: "var(--primary-100)", color: "var(--primary-900)" }}
                  >
                    Upgrade
                  </span>
                )}
              </div>
              <ArchiveSketch variant={opt.sketch} />
              <p className="mt-3" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                {opt.description}
                {opt.value === "full" && plan === "FREE" && (
                  <>
                    {" "}On the Free plan this covers your released meeting; other published
                    meetings show as agenda PDFs.
                  </>
                )}
              </p>
            </label>
          );
        })}
      </div>
      <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
        <label
          className="block font-medium mb-1.5"
          style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}
        >
          Public Visibility Delay
        </label>
        <select
          value={delayCustom ? "custom" : v.publicViewDelayHours}
          disabled={archiveHidden || saving}
          onChange={async (e) => {
            if (e.target.value === "custom") {
              setDelayCustom(true);
              if (v.publicViewDelayHours !== "0") {
                setDelayCustomDays(String(Number(v.publicViewDelayHours) / 24));
              } else {
                setDelayCustomDays("");
              }
              return;
            }
            const next = e.target.value;
            const wasCustom = delayCustom;
            setDelayCustom(false);
            if (!(await update({ publicViewDelayHours: next }))) setDelayCustom(wasCustom);
          }}
          className="rounded-lg px-4 py-3 transition-colors"
          style={{
            border: "1px solid var(--border)",
            background: "var(--surface)",
            color: "var(--text)",
            fontSize: "1rem",
            opacity: archiveHidden ? 0.6 : 1,
            cursor: archiveHidden ? "not-allowed" : "pointer",
          }}
        >
          {PUBLIC_VIEW_DELAY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
          <option value="custom">Custom number of days…</option>
        </select>
        {delayCustom && (
          <div
            className="mt-2 flex items-center gap-2"
            style={{ fontSize: "0.9375rem", color: "var(--text)" }}
          >
            <input
              type="number"
              min={1}
              max={MAX_PUBLIC_VIEW_DELAY_DAYS}
              step={1}
              inputMode="numeric"
              aria-label="Days before the meeting"
              value={delayCustomDays}
              disabled={archiveHidden || saving}
              onChange={(e) => setDelayCustomDays(e.target.value)}
              onBlur={async () => {
                const days = Number(delayCustomDays);
                const hours = days * 24;
                if (delayCustomDays.trim() === "" || !isValidDelayHours(hours)) {
                  setDelayCustomDays(String(Number(v.publicViewDelayHours) / 24));
                  return;
                }
                const next = String(hours);
                if (next === v.publicViewDelayHours) return;
                if (!(await update({ publicViewDelayHours: next }))) {
                  setDelayCustomDays(String(Number(v.publicViewDelayHours) / 24));
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className="rounded-lg px-4 py-3 w-28"
              style={{
                border: "1px solid var(--border)",
                background: "var(--surface)",
                color: "var(--text)",
                fontSize: "1rem",
              }}
            />
            <span>
              days
              {isValidDelayHours(Number(delayCustomDays) * 24) && delayCustomDays.trim() !== ""
                ? ` (${Number(delayCustomDays) * 24} hours) before the meeting`
                : ` — whole days, 1 to ${MAX_PUBLIC_VIEW_DELAY_DAYS}`}
            </span>
          </div>
        )}
        <div className="mt-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
          {archiveHidden ? (
            <span>
              Not applicable while agendas are <strong>HIDDEN</strong> from the public.
            </span>
          ) : (
            <span>
              Logged-in users always see published meetings immediately — this only delays
              visibility for unauthenticated visitors.
            </span>
          )}
        </div>
      </div>
    </FadeIn>
  );
}
