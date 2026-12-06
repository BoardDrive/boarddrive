/**
 * Where a settings panel says whether its last autosave worked, so the modal
 * around it can refuse to throw a failed edit away.
 *
 * Settings panels save as you go (on blur, on a switch flip). The modal closes
 * by unmounting the panel, which takes any edit that failed to save with it —
 * and a save still in flight when the panel unmounts reports its failure to a
 * component that is no longer there. Nobody saw either.
 *
 * Panels report through `useReportSaveState`; `SettingsModal` asks this module
 * before it closes or switches panel: wait for saves that are still running,
 * and if one failed, say so instead of discarding it.
 *
 * Plain module state, not React state: the reporters and the asker are in
 * different parts of the tree, and the asker needs the answer at the moment of
 * the click, not at the next render. No React imports, so it is testable alone.
 */

/**
 * `saving`: a save is running or queued. `failed`: a save failed and the edit is
 * still on screen. `unsaved`: edits made on a panel with an explicit Save button
 * that has not been pressed yet — not a failure, just work that closing loses.
 */
type PanelSaveState = "idle" | "saving" | "failed" | "unsaved";

interface Entry {
  state: Exclude<PanelSaveState, "idle">;
  message: string | null;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of [...listeners]) listener();
}

/** Record where a reporter stands. `idle` removes it. A repeat report is a no-op. */
export function reportSaveState(key: string, state: PanelSaveState, message: string | null = null): void {
  if (state === "idle") {
    if (entries.delete(key)) notify();
    return;
  }
  const prev = entries.get(key);
  if (prev && prev.state === state && prev.message === message) return;
  entries.set(key, { state, message });
  notify();
}

/** Whether any reporter has a save running right now. */
export function savesInFlight(): boolean {
  for (const entry of entries.values()) if (entry.state === "saving") return true;
  return false;
}

/**
 * Saves that failed and have not been followed by a good one. `messages` are the
 * distinct reasons the panels gave, in the order they were reported.
 */
export function failedSaves(): { count: number; messages: string[] } {
  let count = 0;
  const messages: string[] = [];
  for (const entry of entries.values()) {
    if (entry.state !== "failed") continue;
    count++;
    if (entry.message && !messages.includes(entry.message)) messages.push(entry.message);
  }
  return { count, messages };
}

/** How many reporters have edits their Save button has not been pressed for. */
export function unsavedEdits(): number {
  let count = 0;
  for (const entry of entries.values()) if (entry.state === "unsaved") count++;
  return count;
}

/** Call `listener` whenever a report changes anything. Returns the unsubscribe. */
export function subscribeSaveState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resolve once no save is running, or after `timeoutMs`, whichever comes first.
 * "settled" means nothing is in flight (it says nothing about whether the saves
 * worked — ask `failedSaves` for that); "timeout" means one is still going.
 */
export function waitForSavesToSettle(timeoutMs = 6000): Promise<"settled" | "timeout"> {
  if (!savesInFlight()) return Promise.resolve("settled");
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: "settled" | "timeout") => {
      if (timer) clearTimeout(timer);
      unsubscribe();
      resolve(result);
    };
    const unsubscribe = subscribeSaveState(() => {
      if (!savesInFlight()) finish("settled");
    });
    timer = setTimeout(() => finish("timeout"), timeoutMs);
  });
}

/**
 * What the modal does before it lets a panel go: wait out any save still running
 * (`onWaiting` fires first, so the caller can show it is waiting), then say what
 * would be lost: `count` saves that failed (with their `messages`) and `unsaved`
 * panels with edits nobody pressed Save on. Either being non-zero means leaving
 * now would discard something.
 */
export async function settleBeforeLeaving(
  options: { onWaiting?: () => void; timeoutMs?: number } = {},
): Promise<{ count: number; messages: string[]; unsaved: number }> {
  if (savesInFlight()) {
    options.onWaiting?.();
    await waitForSavesToSettle(options.timeoutMs);
  }
  return { ...failedSaves(), unsaved: unsavedEdits() };
}

/** Forget everything. For tests, and for a clean slate when the modal is torn down. */
export function resetSaveGuard(): void {
  entries.clear();
  listeners.clear();
}
