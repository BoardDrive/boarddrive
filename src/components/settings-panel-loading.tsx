"use client";

import { useEffect, useState } from "react";

import BoardDriveLoader from "@/components/boarddrive-loader";

/**
 * How long a settings loading surface stays blank before it admits to being
 * one.
 *
 * Every wait around the settings modal is now normally instant — the chunks
 * are preloaded at idle and on hover, and the settings snapshot is warmed on
 * the same hover (settings-modal-loader.ts). What remains is not a wait so
 * much as a seam: `next/dynamic` wraps `React.lazy`, and a lazy component
 * suspends the FIRST time it renders even when its import has already
 * resolved, because resolution is observed in a microtask. React commits the
 * fallback and swaps it a tick later, so a warm open still painted one frame
 * of the folder mark before the dialog — an indicator appearing and vanishing
 * inside 20ms, which reads as a glitch rather than as progress.
 */
const REVEAL_DELAY_MS = 120;

/**
 * How long the mark stays once it has appeared, even if the thing it was
 * waiting for arrives sooner.
 *
 * The delay above only rules out the frames nobody was meant to see. A load
 * that lands just after it would still flash — mark on at 120ms, gone at
 * 200ms — which is the same glitch a little later. Past this point the
 * indicator has been on screen long enough to read as a load rather than as
 * a blink, so a panel that becomes ready mid-animation waits out the
 * remainder instead of cutting it off.
 */
const MIN_VISIBLE_MS = 450;

/**
 * True once `REVEAL_DELAY_MS` has passed since mount. For loading surfaces
 * that cannot control their own unmount — a `next/dynamic` fallback is torn
 * down the moment its chunk lands — so all they can do is stay blank through
 * the frames that would flash.
 */
export function useDelayedReveal(delayMs: number = REVEAL_DELAY_MS): boolean {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setRevealed(true), delayMs);
    return () => window.clearTimeout(id);
  }, [delayMs]);

  return revealed;
}

/**
 * Whether a panel should still be showing its loading state, and whether the
 * mark inside it should be drawn.
 *
 * `pending` is what replaces a bare `!loaded` in a panel's render: it stays
 * true past the point the data arrives if the mark is mid-appearance, so the
 * panel swaps to content on a boundary the eye can follow. `visible` is false
 * for the first `REVEAL_DELAY_MS`, which is what keeps a fast load from
 * drawing anything at all.
 *
 * Ready on the first render — the common case, since the panels seed
 * themselves from a snapshot the hover already warmed — means neither flag is
 * ever set and the panel paints immediately.
 */
export function useLoadingGate(ready: boolean): { pending: boolean; visible: boolean } {
  const [visible, setVisible] = useState(false);
  const [minServed, setMinServed] = useState(false);

  // Reset on the ready→not-ready EDGE (a "Try again", say) during render
  // rather than in an Effect, the same way useStagedReveal does it: a fresh
  // load is a fresh run of the delay, and adjusting here costs no extra
  // commit.
  const [ranFor, setRanFor] = useState(ready);
  if (ready !== ranFor) {
    setRanFor(ready);
    if (!ready) {
      setVisible(false);
      setMinServed(false);
    }
  }

  useEffect(() => {
    if (ready || visible) return;
    const id = window.setTimeout(() => setVisible(true), REVEAL_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [ready, visible]);

  useEffect(() => {
    if (!visible || minServed) return;
    const id = window.setTimeout(() => setMinServed(true), MIN_VISIBLE_MS);
    return () => window.clearTimeout(id);
  }, [visible, minServed]);

  const pending = !ready || (visible && !minServed);
  return { pending, visible: pending && visible };
}

/**
 * What a settings panel shows while it has nothing to paint yet — the
 * animated folder mark, the same one every dialog's working state uses
 * (BoardDriveLoader).
 *
 * Two waits share it: `next/dynamic`'s fallback while a panel's chunk is
 * still arriving (settings-modal.tsx), and the panel's own "no snapshot yet"
 * state while GET /api/settings is in flight. They used to be two different
 * lines of muted text, so a cold open read as "Loading…" then "Loading
 * settings…" — a visible hand-off between two waits that the user has no
 * reason to know about, on top of a header that painted between them. One
 * indicator across both, with the header held back until there is a panel to
 * head, makes it a single wait.
 *
 * `visible` comes from `useLoadingGate` where the caller has one. Standalone
 * — as a `dynamic()` fallback — it runs its own delay instead.
 */
export default function SettingsPanelLoading({
  label = "Loading settings",
  visible,
  size = 56,
  minHeight = "16rem",
}: {
  label?: string;
  /** Overrides the internal delay; pass `useLoadingGate`'s `visible`. */
  visible?: boolean;
  size?: number;
  /** Held whether or not the mark is drawn, so the reveal cannot shift the layout. */
  minHeight?: string;
}) {
  const delayed = useDelayedReveal();
  const show = visible ?? delayed;

  return (
    <div
      className="flex items-center justify-center px-6 py-16"
      style={{ minHeight, color: "var(--primary-800)" }}
    >
      {show && <BoardDriveLoader size={size} label={label} />}
    </div>
  );
}
