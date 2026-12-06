"use client";

import { usePublicConfig } from "@/lib/public-config";
import { isBetaFeatureName } from "@/lib/features";

export interface ClientFeatureState {
  /** Fully available — render the control normally. */
  enabled: boolean;
  /** Pro-only capability on a non-Pro district — render it with a Pro badge. */
  locked: boolean;
}

/**
 * Read one capability's client-side state from /api/config/public.
 *
 * The server is still the authority — `requireFeature()` 403s regardless of
 * what the client believes. This exists so a district that switched a
 * capability off doesn't see a button that fails when clicked.
 *
 * Starts optimistic (`enabled: true`): every registry capability with a client
 * surface defaults ON, so the common case never flashes the control away and
 * back. A district that turned something off sees it disappear a moment after
 * first paint, which is the rare path and the harmless direction to be wrong in.
 */
export function useFeature(prefix: string, name: string): ClientFeatureState {
  const config = usePublicConfig(prefix);
  const f = config?.features?.[name];
  if (!f) return { enabled: true, locked: false };
  return { enabled: f.enabled === true, locked: f.locked === true };
}

/**
 * Has the platform granted this district a beta? For settings pages, which
 * draw the district's own switch for a beta only once it is granted.
 *
 * Returns a lookup rather than one answer because a settings tile holds
 * several rows. Unlike `useFeature` it starts pessimistic for a beta: hidden
 * until the config says granted, since flashing a switch the district cannot
 * use is the wrong direction to be wrong in. Always true for a non-beta.
 */
export function useBetaGranted(prefix: string): (name: string) => boolean {
  const config = usePublicConfig(prefix);
  return (name) => !isBetaFeatureName(name) || config?.features?.[name]?.granted === true;
}
