"use client";

import { useEffect } from "react";

/**
 * Unregisters any service worker this site installed in the browser.
 *
 * The app no longer uses one (see public/sw.js, which now removes itself on
 * its next update check). This covers the browsers that have not re-checked
 * /sw.js yet: the old worker is dropped on the first page load after this
 * deploy, so it never answers another request after the next navigation.
 *
 * Deferred to idle time so it never competes with the page being loaded.
 * Renders nothing; mounted once from the app shell.
 */
export default function ServiceWorkerRemoval() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const run = () => {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
      // The old worker's caches (loading-screen images, attachments): all ours
      // were named "bd-…".
      if ("caches" in window) {
        caches
          .keys()
          .then((keys) => Promise.all(keys.filter((k) => k.startsWith("bd-")).map((k) => caches.delete(k))))
          .catch(() => {});
      }
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 5_000 });
      return () => window.cancelIdleCallback(id);
    }
    const t = window.setTimeout(run, 2_000);
    return () => window.clearTimeout(t);
  }, []);

  return null;
}
