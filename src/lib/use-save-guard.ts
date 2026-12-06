"use client";

import { useEffect, useId, useMemo, useRef } from "react";
import { reportSaveState } from "@/lib/settings-save-guard";

/**
 * How a settings panel tells the modal around it where its autosave stands (see
 * settings-save-guard.ts for why). Call the three methods from the save
 * function itself:
 *
 * ```ts
 * const guard = useSaveGuard();
 * const save = async () => {
 *   guard.saving();
 *   try { await write(); guard.saved(); }
 *   catch (err) { guard.failed(message); }
 * };
 * ```
 *
 * These report at the moment they are called, not through an effect, so the
 * modal sees a save the instant it starts. A control that puts its value back
 * when a save fails has nothing left to lose: it calls `saved()` after the
 * revert so the modal does not warn about an edit that is no longer there.
 *
 * Reports from a panel that has already unmounted are ignored, and the panel's
 * entry is cleared when it unmounts: a save that finishes after the modal has
 * closed must not leave a stale "failed" behind for the next time it opens.
 */
export function useSaveGuard() {
  const key = useId();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reportSaveState(key, "idle");
    };
  }, [key]);

  return useMemo(
    () => ({
      /** A save has started, or an edit is queued and about to be saved. */
      saving: () => {
        if (mounted.current) reportSaveState(key, "saving");
      },
      /** Nothing unsaved is left: the save worked, or the control reverted to what the server has. */
      saved: () => {
        if (mounted.current) reportSaveState(key, "idle");
      },
      /** The save failed and the edit is still on screen, unsaved. */
      failed: (message?: string | null) => {
        if (mounted.current) reportSaveState(key, "failed", message ?? null);
      },
    }),
    [key],
  );
}

/**
 * For a panel with an explicit Save button: report whether it has edits nobody has
 * saved yet, so closing the modal asks before throwing them away.
 *
 * ```ts
 * useUnsavedGuard(credentialsDirty || modelsDirty);
 * ```
 *
 * Unlike `useSaveGuard` this follows render state (`dirty` is derived from the
 * form against what the server has), so it reports from an effect. It is a
 * separate report from the save's own (`useSaveGuard`'s saving / failed), so a
 * failed save and the unsaved edit behind it show as both, and neither clears
 * the other. The entry is removed when the panel unmounts.
 */
export function useUnsavedGuard(dirty: boolean) {
  const key = useId();

  useEffect(() => {
    reportSaveState(key, dirty ? "unsaved" : "idle");
  }, [key, dirty]);

  useEffect(() => () => reportSaveState(key, "idle"), [key]);
}
