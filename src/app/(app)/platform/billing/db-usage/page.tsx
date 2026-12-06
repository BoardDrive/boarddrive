"use client";

/**
 * Neon database usage and estimated spend, per district. Lives under
 * /platform/billing alongside AI usage: fleet-wide infra spend is platform-level
 * data, and PLATFORM_ADMIN cannot reach /admin/* pages.
 */

import { BillingTabs } from "../_shared";
import { DbUsagePanel } from "@/components/db-usage-panel";

export default function PlatformDbUsagePage() {
  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="mb-6">
        <h1
          className="font-semibold tracking-tight mt-1"
          style={{
            fontFamily: "var(--font-display)",
            color: "var(--primary-900)",
            fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
          }}
        >
          Database Usage
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          What each district&apos;s Neon database is costing this month and last.
        </p>
      </div>

      <BillingTabs />

      <DbUsagePanel />
    </div>
  );
}
