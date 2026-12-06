"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { analyticsBeforeSend } from "@/lib/analytics-privacy";

/**
 * Vercel Analytics and Speed Insights, with the URL they report filtered
 * (src/lib/analytics-privacy.ts). A client component because `beforeSend` is a
 * function and the root layout is a server component.
 */
export default function AnalyticsMount() {
  return (
    <>
      <Analytics beforeSend={analyticsBeforeSend} />
      <SpeedInsights beforeSend={analyticsBeforeSend} />
    </>
  );
}
