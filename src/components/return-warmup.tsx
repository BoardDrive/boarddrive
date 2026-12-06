"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useRole } from "@/lib/role-context";
import { isDemoPath } from "@/lib/demo/constants";
import { createReturnTracker, selectWarmHrefs, WARM_HEAD_PATHS } from "@/lib/return-warmup";

/**
 * Warms the server and re-prefetches on-screen links when the user comes back
 * to an idle tab, so the first click after a break does not pay the cold
 * start. See @/lib/return-warmup for what goes cold and why.
 *
 * Besides /api/warm (the district database), it sends a HEAD to each route in
 * WARM_HEAD_PATHS so the functions serving them boot too.
 *
 * Signed-in sessions only: /api/warm refuses anyone else, and the demo has no
 * server to warm (its calls are answered in the browser).
 *
 * A link opts out with `data-return-warm="off"` — for a destination whose
 * prefetch is deliberately withheld (see the Archive link in nav-bar.tsx).
 *
 * Renders nothing; mounted once from the app shell.
 */
export default function ReturnWarmup() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, tenantSlug } = useRole();
  // Read at warm time, not captured: a navigation must not re-arm the tracker.
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const enabled = user !== null && !isDemoPath(pathname);
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  useEffect(() => {
    if (!enabled) return;
    const tracker = createReturnTracker(Date.now());

    const warm = () => {
      fetch(`${prefix}/api/warm`, { cache: "no-store" }).catch(() => {});
      for (const path of WARM_HEAD_PATHS) {
        fetch(`${prefix}${path}`, { method: "HEAD", cache: "no-store" }).catch(() => {});
      }
      for (const href of selectWarmHrefs(visibleLinkHrefs(), pathnameRef.current)) {
        router.prefetch(href);
      }
    };
    const onPresence = () => {
      if (document.visibilityState !== "visible") return;
      if (tracker.seen(Date.now())) warm();
    };

    // Any one of these is the user being back; the tracker makes the rest
    // no-ops until they have been idle again. pointermove is the common case
    // (a hand back on the mouse), visibilitychange and focus cover returning
    // from another tab or app, keydown and pointerdown cover keyboard and touch.
    const opts: AddEventListenerOptions = { passive: true, capture: true };
    document.addEventListener("visibilitychange", onPresence);
    window.addEventListener("focus", onPresence);
    document.addEventListener("pointermove", onPresence, opts);
    document.addEventListener("pointerdown", onPresence, opts);
    document.addEventListener("keydown", onPresence, opts);
    return () => {
      document.removeEventListener("visibilitychange", onPresence);
      window.removeEventListener("focus", onPresence);
      document.removeEventListener("pointermove", onPresence, opts);
      document.removeEventListener("pointerdown", onPresence, opts);
      document.removeEventListener("keydown", onPresence, opts);
    };
  }, [enabled, prefix, router]);

  return null;
}

/** hrefs of the in-viewport links, in DOM order (sidebar first, then page). */
function visibleLinkHrefs(): string[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const hrefs: string[] = [];
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (a.dataset.returnWarm === "off" || a.target === "_blank" || a.hasAttribute("download")) continue;
    const r = a.getBoundingClientRect();
    // Zero-size covers display:none and collapsed menus.
    if (r.width === 0 || r.height === 0) continue;
    if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
    hrefs.push(a.getAttribute("href")!);
  }
  return hrefs;
}
