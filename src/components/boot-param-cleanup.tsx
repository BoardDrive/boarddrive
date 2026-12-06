"use client";

import { useEffect } from "react";
import { BOOT_PARAM } from "@/lib/root-redirect";

/**
 * Removes `__bd_boot=1` from the address bar once the real page has loaded.
 *
 * The service worker's instant loading screen (public/boot-loader.html)
 * re-requests the page with that parameter so the worker lets the request
 * through to the server. Nothing reads it; it only has to stay out of
 * bookmarks and copied links.
 *
 * window.history.replaceState with `null` state is Next's supported way to
 * change the URL without a navigation: the App Router picks the new URL up.
 * It is deferred a tick because a child's effect runs before the App Router's
 * own, and the router only syncs a replaceState made after it has mounted.
 */
export default function BootParamCleanup() {
  useEffect(() => {
    const t = window.setTimeout(() => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has(BOOT_PARAM)) return;
      url.searchParams.delete(BOOT_PARAM);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
