"use client";

/**
 * "District settings just changed" — announced by every client-side settings
 * save, heard by pages that rendered from those settings so they can catch up
 * without a reload.
 *
 * Two channels: a window event for this tab (a BroadcastChannel never delivers
 * to the context that posted), and a BroadcastChannel for the user's other
 * tabs. A tab that hears another tab's save also drops its settings snapshot,
 * which would otherwise hand the next settings panel to mount the old values.
 *
 * It carries keys, never values: a listener re-reads from the server, which is
 * what applies plan pins and defaults.
 */

import { useEffect, useRef } from "react";
import { invalidateSettingsSnapshot } from "@/lib/settings-snapshot";

const EVENT = "bd:settings-changed";
const CHANNEL = "bd-settings";

let channel: BroadcastChannel | null | undefined;
function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
    channel?.addEventListener("message", () => invalidateSettingsSnapshot());
  }
  return channel;
}

/** Call after a settings write succeeds, with the keys it wrote. */
export function announceSettingsChange(keys: readonly string[]): void {
  if (typeof window === "undefined" || keys.length === 0) return;
  const detail = { keys: [...keys] };
  window.dispatchEvent(new CustomEvent(EVENT, { detail }));
  try {
    getChannel()?.postMessage(detail);
  } catch {
    // A closed or unavailable channel only costs the other tabs their update.
  }
}

/**
 * Run `onChange` when a save (in this tab or another) touched a key `matches`
 * accepts. Calls are coalesced per task, so a save of several keys is one call.
 */
export function useSettingsChanged(
  matches: (key: string) => boolean,
  onChange: () => void,
): void {
  const latest = useRef({ matches, onChange });
  useEffect(() => {
    latest.current = { matches, onChange };
  });

  useEffect(() => {
    let queued = false;
    const hear = (keys: unknown) => {
      if (!Array.isArray(keys) || !keys.some((k) => typeof k === "string" && latest.current.matches(k))) return;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        latest.current.onChange();
      });
    };
    const onEvent = (e: Event) => hear((e as CustomEvent<{ keys?: unknown }>).detail?.keys);
    const onMessage = (e: MessageEvent<{ keys?: unknown }>) => hear(e.data?.keys);

    window.addEventListener(EVENT, onEvent);
    const ch = getChannel();
    ch?.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener(EVENT, onEvent);
      ch?.removeEventListener("message", onMessage);
    };
  }, []);
}
