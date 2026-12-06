"use client";

/**
 * Paces the checklist's FIRST look at a settled setup run, instead of handing
 * back a state that shows every row checked off in the same instant the
 * checklist appears.
 *
 * That instant-done flash is what `DriveConnectModal` actually hits on the
 * common path: share → save → write-test (`useDriveFolderSetup`) runs behind
 * the explainer video and is normally finished well before the video ends, so
 * the moment the checklist mounts it would show all three rows checked
 * simultaneously — nothing to watch, no sense that anything happened. The
 * three rows exist to be a "just for show" reveal of work that already
 * happened, per how this feature was asked for, and a reveal that shows
 * everything at once isn't one.
 *
 * The mechanism is a single idea: derive how many rows the run has ACTUALLY
 * reached (`targetIndexFor`, 0-3 — the same count DriveFolderSetupSteps
 * already implies from `phase`/`error`), and let the number of rows this hook
 * SHOWS as resolved climb toward that real count at a rate cap of one row per
 * tick. It can never show more than the real run has reached, and it can
 * never go backwards.
 *
 * That one rule handles both paths with no branching between them:
 *
 *  - **Settled before the checklist ever appears** (the common case): the real
 *    count starts at 3 (or the error's row) the instant this activates, and
 *    the shown count climbs 0 → 1 → 2 → 3 one tick at a time — the march the
 *    feature asked for.
 *  - **Still genuinely running** (a slow write-test, say): the real count
 *    climbs on its own, paced by actual network round trips that already take
 *    longer than one tick, so the rate cap is never the binding constraint —
 *    what's shown just tracks the real run live, exactly as before this
 *    existed. If it settles mid-tick anyway, the cap catches that too: no
 *    code path forks for it.
 *
 * Once the shown count catches up to the real one, this returns the real
 * `setup` object outright rather than a synthetic frame — so Retry, Copy, and
 * every other live affordance keep working unmodified, and a later retry (a
 * genuinely fresh run) is shown live rather than re-marched, since by then the
 * shown count is already sitting at or above the freshly-reset real count.
 */

import { useEffect, useState } from "react";
import type { DriveFolderSetupState, SetupPhase } from "./use-drive-folder-setup";

/** Ordered the same way the checklist rows are: share, save, write-test. */
const REVEAL_PHASES: SetupPhase[] = ["sharing", "saving", "testing"];

/** How long to hold each row before letting the next one catch up. */
const REVEAL_STEP_DELAY_MS = 700;

/**
 * How many rows the run has actually reached — 0 to 3. Used both as the
 * ceiling the shown count climbs toward and, once shown catches ceiling, to
 * decide whether the mid-march synthetic frame or the real live one is what's
 * on screen.
 *
 * Exported for its own test: this is the one piece of the pacing that is pure
 * and worth pinning directly. The timer stepping around it has no unit-test
 * seam in this repo (no DOM/testing-library harness for hooks) and is left to
 * be verified by hand, same as this file's sibling `shareSettleDelay`.
 */
export function targetIndexFor(state: DriveFolderSetupState): number {
  if (state.error) return REVEAL_PHASES.indexOf(state.phase);
  if (state.phase === "done") return REVEAL_PHASES.length;
  return REVEAL_PHASES.indexOf(state.phase);
}

export function useStagedReveal(
  setup: DriveFolderSetupState,
  active: boolean
): DriveFolderSetupState {
  const [shown, setShown] = useState(0);
  const target = targetIndexFor(setup);

  // Reset during render on the inactive→active EDGE, not continuously while
  // inactive — the React-recommended way to adjust state on a change without
  // the extra commit-then-effect render an Effect would add, same fix as
  // DriveConnectModal's videoFolderId reset. A fresh activation (a new pick,
  // after "Choose a different folder") should start its own march rather than
  // resuming wherever the previous one left off; while inactive, nothing
  // reads `shown` at all, so there is nothing to hold it at.
  const [primedFor, setPrimedFor] = useState(active);
  if (active !== primedFor) {
    setPrimedFor(active);
    if (active) setShown(0);
  }

  useEffect(() => {
    if (!active || shown >= target) return;
    const timer = setTimeout(() => {
      setShown((n) => Math.min(n + 1, target));
    }, REVEAL_STEP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active, shown, target]);

  if (!active || shown >= target) return setup;

  // Mid-march: synthesize "this many rows done, the next one active" from the
  // same fields DriveFolderSetupSteps already derives row state from. `error`
  // and `result` stay null here on purpose — whichever one the real run
  // landed on only appears once `shown` reaches it.
  return {
    ...setup,
    phase: REVEAL_PHASES[shown],
    shareOk: shown >= 1 ? true : null,
    error: null,
    result: null,
    title: "Setting up your Drive folder",
  };
}
