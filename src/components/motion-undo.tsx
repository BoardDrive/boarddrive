"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MotionSnapshot } from "@/lib/minutes-motion";

/** How long "Motion removed. Undo" stays up. */
const MOTION_UNDO_WINDOW_MS = 8000;

/**
 * Undo for "Remove motion".
 *
 * Removing a motion wipes its text, mover, seconder, every vote and the result
 * at once and autosaves that, and the minutes editors are used live during a
 * meeting, where a misplaced tap is likely and a confirm dialog would be in the
 * way. So the removal stays instant and this keeps what it cleared for a few
 * seconds.
 *
 * One undo is pending at a time (a new removal replaces it). `key` says which
 * motion it belongs to, so a strip only shows under the item or section it came
 * from. `restore` receives the key and the snapshot, and applies the snapshot
 * as a patch.
 *
 * ```tsx
 * const undo = useMotionUndo((_key, snapshot) => onUpdate(snapshot));
 * // when removing:   undo.remember("m", snapshotMotion(row)); onUpdate({ ...CLEARED_MOTION });
 * // where it was:    {!showMotion && undo.strip("m")}
 * ```
 */
export function useMotionUndo(restore: (key: string, snapshot: MotionSnapshot) => void) {
  const [pending, setPending] = useState<{ key: string; snapshot: MotionSnapshot } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => stopTimer, [stopTimer]);

  const remember = useCallback(
    (key: string, snapshot: MotionSnapshot) => {
      stopTimer();
      setPending({ key, snapshot });
      timer.current = setTimeout(() => {
        timer.current = null;
        setPending(null);
      }, MOTION_UNDO_WINDOW_MS);
    },
    [stopTimer],
  );

  const strip = (key: string) =>
    pending && pending.key === key ? (
      <MotionUndoStrip
        onUndo={() => {
          stopTimer();
          setPending(null);
          restore(pending.key, pending.snapshot);
        }}
      />
    ) : null;

  return { remember, strip };
}

/** "Motion removed. Undo" — drawn where the removed motion was. */
function MotionUndoStrip({ onUndo }: { onUndo: () => void }) {
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 rounded-lg border border-border-light bg-card px-3 py-1 text-sm text-text-muted"
    >
      <span>Motion removed.</span>
      <button
        type="button"
        onClick={onUndo}
        className="min-h-9 rounded-md px-3 font-semibold text-primary-700 transition-colors hover:bg-black/5"
      >
        Undo
      </button>
    </div>
  );
}
