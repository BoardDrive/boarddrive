"use client";

/**
 * AI spend and usage, per district.
 *
 * Lives under /platform/billing rather than on /admin/settings/ai, where the
 * rest of the AI configuration sits, because a platform admin cannot reach that
 * page. Fleet-wide spend is platform-level data anyway.
 */

import { BillingTabs } from "../_shared";
import { AiUsagePanel } from "@/components/ai-usage-panel";

export default function PlatformAiUsagePage() {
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
          AI Usage
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          What each district spent on AI this month and last, straight from the gateway.
        </p>
      </div>

      <BillingTabs />

      <AiUsagePanel />
    </div>
  );
}
