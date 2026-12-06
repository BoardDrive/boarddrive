"use client";

import { ArrowLeft, RotateCcw, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DEMO_BANNER_HEIGHT } from "@/lib/banners";

/**
 * Full-width /demo strip. In document flow (like PreviewBanner /
 * ImpersonationBanner) so it pushes the page down; AppShell publishes its
 * height as part of `--banner-offset` so the fixed sidebar, mobile header and
 * agenda quick-view clear it instead of sitting underneath.
 */
export default function DemoBanner() {
  // The demo is one screen, so both ways out lead to the home page. A full
  // load rather than router.push: "/" is the marketing site, not an app route.
  const goHome = () => {
    window.location.href = "/";
  };

  const goSignup = () => {
    window.location.href = "/signup";
  };

  // The store (and the seed agenda it carries) is loaded only when asked
  // for: this banner sits in AppShell, so a static import put the demo's
  // sample data in every page's bundle.
  const reset = async () => {
    const { resetDemoState } = await import("@/lib/demo/store");
    resetDemoState();
    window.location.href = "/demo";
  };

  return (
    <div
      role="status"
      className="sticky top-0 z-[10000] flex items-center gap-x-4 border-b px-4"
      style={{
        height: DEMO_BANNER_HEIGHT,
        background: "var(--card)",
        borderColor: "var(--border-light)",
      }}
    >
      <Button variant="ghost" size="icon" onClick={goHome} aria-label="Back to the home page" title="Back to the home page">
        <ArrowLeft className="size-4" />
      </Button>
      <span
        className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[.07em]"
        style={{ background: "var(--primary-200)", color: "var(--primary-900)" }}
      >
        Demo
      </span>
      <p
        className="min-w-0 flex-1 truncate text-[13px] leading-snug"
        style={{ color: "var(--text-muted)" }}
      >
        This is the real agenda builder with a made-up district in it.
        Everything you type stays in this browser — no account, and nothing is
        sent to a server.
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button variant="ghost" size="sm" onClick={reset}>
          <RotateCcw className="size-4" />
          Start over
        </Button>
        <Button size="sm" onClick={goSignup}>
          Sign up free
        </Button>
        <Button variant="ghost" size="icon" onClick={goHome} aria-label="Exit the demo" title="Exit the demo">
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
}
