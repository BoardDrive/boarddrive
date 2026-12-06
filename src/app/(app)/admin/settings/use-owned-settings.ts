"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRole } from "@/lib/role-context";
import { createApi } from "@/lib/api-client";
import { peekSettingsSnapshot, readSettingsSnapshot, invalidateSettingsSnapshot } from "@/lib/settings-snapshot";
import { useSaveGuard } from "@/lib/use-save-guard";

/** Where an autosave stands: drives the shared "Saving… / Saved / Save failed" cue. */
export type AutosaveStatus = "" | "saving" | "saved" | "error";

/** How long "Saved" stays up after an autosave lands. */
const SAVED_SHOWN_MS = 2000;

/**
 * For a settings tile that OWNS its keys: it reads them itself and saves only
 * them, and no page that renders it keeps a copy. That is what lets a tile move
 * between settings panels (or appear on two) without one panel writing a stale
 * value over another's — the shared snapshot is invalidated on every save, so
 * each mount reads what was last set. See AiMinutesCard, the first of these.
 */
export function useOwnedSettings<T>(
  initialSettings: Record<string, string> | null,
  derive: (data: Record<string, string> | null) => T,
) {
  const { tenantSlug } = useRole();
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const seedSettings = initialSettings ?? peekSettingsSnapshot(tenantSlug);
  const [value, setValue] = useState<T>(() => derive(seedSettings));
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<AutosaveStatus>("");
  // A ref, not state: a same-tick second flip must see the first one running.
  const commitInFlight = useRef(false);
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();

  // A cold mount (no server seed, no warm snapshot) fetches once.
  useEffect(() => {
    if (seedSettings !== null || !tenantSlug) return;
    let cancelled = false;
    readSettingsSnapshot(tenantSlug, () => api.settings.get())
      .then((data) => {
        if (!cancelled) setValue(derive(data));
      })
      .catch((err) => console.error("[settings] owned tile load failed:", err));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, tenantSlug]);

  /**
   * Write `body` (this tile's keys only) and drop the shared snapshot around it.
   * Resolves `false` when the write failed, so a Save button can say so instead
   * of showing "Saved"; toggles that call this without checking are unaffected.
   */
  const save = async (body: Record<string, string>): Promise<boolean> => {
    setError(null);
    guard.saving();
    try {
      invalidateSettingsSnapshot();
      await api.settings.update(body);
      invalidateSettingsSnapshot();
      guard.saved();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Save failed";
      setError(message);
      // The edit is still on screen and unsaved (a Save-button tile). `commit`
      // below reverts instead, and says so to the guard when it does.
      guard.failed(message);
      return false;
    }
  };

  /**
   * Autosave for a switch / radio / select: show `next` at once, write it, and
   * put `prev` back if the write fails (the error line says why). Refuses a
   * second call while one is running, and `saving` lets the control disable
   * itself so two quick flips cannot race. Resolves whether the write landed.
   * `prev` defaults to the value this render saw, which is right because the
   * control is disabled while a commit is in flight.
   */
  const commit = async (
    next: T,
    toBody: (next: T) => Record<string, string>,
    prev: T = value,
  ): Promise<boolean> => {
    if (commitInFlight.current) return false;
    commitInFlight.current = true;
    setValue(next);
    setStatus("saving");
    let ok = false;
    try {
      ok = await save(toBody(next));
    } finally {
      commitInFlight.current = false;
    }
    if (ok) {
      setStatus("saved");
      setTimeout(() => setStatus((s) => (s === "saved" ? "" : s)), SAVED_SHOWN_MS);
    } else {
      setValue(prev);
      // Put back: nothing unsaved is left to lose on close.
      guard.saved();
      setStatus("error");
    }
    return ok;
  };

  return { value, setValue, save, commit, status, saving: status === "saving", error };
}
