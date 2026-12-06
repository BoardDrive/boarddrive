"use client";

/**
 * Full-page route skeletons for client navigation are retired — the top
 * progress bar covers those transitions instead (see NavigationProgress +
 * progressWaitsForContent). This component is kept mounted from AppShell so
 * we do not churn imports; it intentionally renders nothing.
 */
export default function RouteTransitionOverlay() {
  return null;
}
