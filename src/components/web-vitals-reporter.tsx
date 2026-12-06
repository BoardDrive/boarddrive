"use client";

import { useReportWebVitals } from "next/web-vitals";
import { track } from "@vercel/analytics";
import { webVitalsRoute } from "@/lib/web-vitals-route";

// Captured at module load: every metric web-vitals reports belongs to the hard
// page load (FCP/LCP/TTFB) or is accumulated across it (CLS/INP), so it is
// filed under the route the visitor landed on, not wherever a later client
// navigation took them before the tab was hidden.
const landingRoute =
  typeof window === "undefined" ? "/" : webVitalsRoute(window.location.pathname);

// Defined outside the component so useReportWebVitals gets a stable callback
// and does not re-subscribe on every render.
function report(metric: { name: string; value: number }) {
  // CLS is unitless (keep three decimals); the others are milliseconds.
  const value =
    metric.name === "CLS" ? Math.round(metric.value * 1000) / 1000 : Math.round(metric.value);
  // Two properties: the most a Web Analytics custom event carries on Pro
  // without the Plus add-on. Device type and country come with every event.
  track(`vital:${metric.name}`, { route: landingRoute, value });
}

/**
 * Sends each Core Web Vital as a Vercel Web Analytics custom event
 * (`vital:LCP`, `vital:INP`, …) so the per-metric breakdown Speed Insights
 * keeps behind its Plus tier can be read from the Events tab instead. Renders
 * nothing; mounted once in the root layout beside <SpeedInsights />.
 */
export default function WebVitalsReporter() {
  useReportWebVitals(report);
  return null;
}
