"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useRole } from "@/lib/role-context";
import {
  settingsPanelFromPathname,
  useSettingsModal,
} from "@/lib/settings-modal-context";
import { loadSettingsModal, preloadSettingsModal } from "@/components/settings-modal-loader";

// Resolved through the shared loader so the hover/idle preload and this lazy
// component are one chunk request (see settings-modal-loader.ts).
const SettingsModal = dynamic(() => loadSettingsModal(), {
  ssr: false,
  loading: ModalOpening,
});

/** Delay before an idle chunk preload runs; long enough to stay out of the page's own loads. */
const IDLE_PRELOAD_DELAY_MS = 2000;

/**
 * `next/dynamic` still suspends on the first render even when the chunk is
 * warm (settings-modal-loader.ts). A fallback that draws the folder mark on a
 * white card therefore flashes between the click and the dialog — exactly the
 * glitch the delayed reveal tried to hide, and still lost when the chunk took
 * just longer than the delay.
 *
 * Stay blank. Hover/idle preload makes the wait short; inventing a second
 * loading surface in front of the modal is worse than a quiet gap.
 */
function ModalOpening() {
  return null;
}

/**
 * Lazy-mounts the settings modal (same pattern as HelpMount) and converts
 * legacy /admin/* deep links into "open the modal on that panel, then park on
 * the dashboard" so the tier-2 settings chrome is never needed again.
 */
export default function SettingsModalMount() {
  const { everOpened, open, openSettings } = useSettingsModal();
  const { role, user, tenantSlug } = useRole();
  const pathname = usePathname();
  const router = useRouter();
  const canUse =
    !!user && (role === "SUPERUSER" || role === "PLATFORM_ADMIN");
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  useEffect(() => {
    if (!canUse) return;
    const panel = settingsPanelFromPathname(pathname);
    if (!panel) return;
    // Platform tenants page is also reachable from /platform — only hijack the
    // admin-flavoured deep links and the districts entry when we arrived via
    // the old settings sub-nav path. /platform/tenants stays a full page for
    // platform chrome; opening Districts from the modal embeds it instead.
    if (panel === "districts" && pathname.startsWith("/platform")) {
      // Still allow opening via Settings → Districts inside the modal; just
      // don't auto-intercept a direct visit to the platform tenants page.
      return;
    }
    openSettings(panel);
    router.replace(`${prefix}/dashboard`);
  }, [canUse, pathname, openSettings, prefix, router]);

  // Warm the modal's two chunks once the page has settled, for the roles that
  // can open it. Code only — the settings snapshot is warmed on hover instead
  // (settings-modal-loader.ts says why). requestIdleCallback where the browser
  // has it; a plain timeout elsewhere.
  useEffect(() => {
    if (!canUse) return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(() => preloadSettingsModal(), { timeout: IDLE_PRELOAD_DELAY_MS * 2 });
      return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(preloadSettingsModal, IDLE_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [canUse]);

  if (!everOpened && !open) return null;
  return <SettingsModal />;
}
