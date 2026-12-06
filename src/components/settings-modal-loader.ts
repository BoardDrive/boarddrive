"use client";

import { createApi } from "@/lib/api-client";
import { readSettingsSnapshot } from "@/lib/settings-snapshot";

/**
 * The single import site for the settings modal's chunks, so they can be
 * warmed before the click that needs them.
 *
 * A cold open of Settings used to be three serial waits, none of which could
 * start before the previous one finished: the modal's own chunk (the mount
 * only renders it once `everOpened`), then the first panel's chunk (a second
 * `next/dynamic` inside the modal), then GET /api/settings from the panel's
 * mount effect. On a dev server the two chunk waits are on-demand compiles
 * and add up to seconds; in production they are two round trips plus a cold
 * API function. Nothing about the settings themselves is slow — the wait is
 * the shape of the loading, not the size of the data.
 *
 * Warming needs the loader and the render site to be the SAME import
 * expression, which is why both go through here rather than each holding its
 * own `import()`: two import expressions for one file are two chunk groups,
 * and priming one does nothing for the other (see quality-review-loader.ts,
 * which learned this first).
 *
 * **Warming does not by itself remove the loading frame.** `dynamic()` wraps
 * `React.lazy`, and a lazy component suspends the FIRST time it renders even
 * when its import promise has already resolved — resolution is observed in a
 * microtask, so React commits the fallback and swaps it a tick later. Against
 * a warm chunk that is one painted frame of a loading indicator, which is the
 * flash this had: the folder mark appearing for an instant before the dialog.
 * The fallbacks answer that themselves by staying blank until the wait is
 * real (see settings-panel-loading.tsx) — so a warm open paints nothing in
 * between, and only a genuinely slow chunk ever shows an indicator.
 *
 * A failed load is dropped rather than cached: a preload that lost its
 * connection must not leave the modal permanently broken for the click that
 * follows, so the next call starts a fresh import.
 */
type SettingsModalComponent = (typeof import("./settings-modal"))["default"];
type MeetingPanelComponent =
  (typeof import("@/app/(app)/admin/settings/meeting/meeting-settings-client"))["default"];

let modal: Promise<SettingsModalComponent> | null = null;
let meetingPanel: Promise<MeetingPanelComponent> | null = null;

// Both resolve to the component rather than the module namespace: `dynamic()`
// accepts either, and naming `.default` here is what lets knip see the export
// as used through a dynamic import.
export function loadSettingsModal(): Promise<SettingsModalComponent> {
  modal ??= import("./settings-modal")
    .then((mod) => mod.default)
    .catch((err) => {
      modal = null;
      throw err;
    });
  return modal;
}

/** The panel the modal opens on. The others load on demand, as before. */
export function loadMeetingSettingsPanel(): Promise<MeetingPanelComponent> {
  meetingPanel ??= import("@/app/(app)/admin/settings/meeting/meeting-settings-client")
    .then((mod) => mod.default)
    .catch((err) => {
      meetingPanel = null;
      throw err;
    });
  return meetingPanel;
}

/**
 * Fetch both chunks now so that opening the modal finds them in the module
 * cache. Idempotent and fire-and-forget; safe to call from an idle callback
 * on page load and again from a hover.
 */
export function preloadSettingsModal(): void {
  void loadSettingsModal().catch(() => {});
  void loadMeetingSettingsPanel().catch(() => {});
}

/**
 * Start GET /api/settings into the shared snapshot cache so the first panel
 * seeds itself during render instead of showing a loader and fetching.
 *
 * Deliberately NOT called on page load, unlike the chunks: the snapshot has
 * no TTL (settings-snapshot.ts explains why), so warming it at mount would
 * stretch its lifetime from "a settings session" to "since this page loaded".
 * A hover or focus on the Settings button is a moment before the click, which
 * keeps that window short. Mirrors the panel's own fetch guard: no slug, no
 * request.
 */
function warmSettingsSnapshot(tenantSlug: string | null): void {
  if (!tenantSlug) return;
  const api = createApi(tenantSlug);
  void readSettingsSnapshot(tenantSlug, () => api.settings.get()).catch(() => {});
}

/** Chunks plus snapshot — what the Settings button warms on hover/focus. */
export function warmSettingsModal(tenantSlug: string | null): void {
  preloadSettingsModal();
  warmSettingsSnapshot(tenantSlug);
}
