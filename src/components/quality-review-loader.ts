"use client";

/**
 * The single import site for the quality review panel's chunk.
 *
 * `QualityReviewMount` stays empty until a review is needed or the agenda
 * drawer warms this module, so the chunk would otherwise start loading only
 * once an Agenda → AI Review swap is already underway.
 *
 * Warming needs the loader and the mount to be the SAME import, which is why
 * this module exists rather than a bare `import()` at each call site: two
 * import expressions for one file are two chunk groups, and priming one does
 * nothing for the other. Both go through here, so the promise is shared.
 *
 * `getQualityReviewPanelSync` exposes the resolved default export so the mount
 * can paint on the same commit as `primePanel` without waiting for an effect.
 */
import type { ComponentType } from "react";

type PanelModule = typeof import("./quality-review-panel");

let pending: Promise<PanelModule> | null = null;
let cachedDefault: ComponentType | null = null;

export function loadQualityReviewPanel() {
  pending ??= import("./quality-review-panel").then((mod) => {
    cachedDefault = mod.default;
    return mod;
  });
  return pending;
}

/** Resolved panel component, or null if the chunk has not loaded yet. */
export function getQualityReviewPanelSync(): ComponentType | null {
  return cachedDefault;
}
