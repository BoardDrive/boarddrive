"use client";

/**
 * Every paid vendor the deployment depends on, in one place — a live
 * connectivity/cost check where one exists, a manual staleness tracker where
 * it doesn't. Lives under /platform/settings for the same reason: fleet-wide
 * vendor status is platform-level data, and
 * PLATFORM_ADMIN cannot reach /admin/*.
 */

import { SettingsTabs } from "../_shared";
import { ServicesStatusPanel } from "@/components/services-status-panel";

export default function PlatformServicesPage() {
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
          Services
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          Every paid API and subscription this deployment relies on, and whether it needs a look.
        </p>
      </div>

      <SettingsTabs />

      <ServicesStatusPanel />
    </div>
  );
}
