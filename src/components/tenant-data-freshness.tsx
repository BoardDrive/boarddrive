"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  flushTenantDataMutations,
  setCacheRefresher,
} from "@/lib/tenant-data-freshness";
import { routeRendersNoServerData } from "@/lib/route-skeleton";

/**
 * Hands the app router to the tenant-data freshness module, which invalidates
 * Next's client router cache after a write. See @/lib/tenant-data-freshness
 * for why that invalidation has to happen at write time rather than on the
 * page that would render stale.
 *
 * It also flushes the coalescing window on navigation intent. The window is
 * there to collapse a burst of writes, but a pending invalidation is exactly
 * the thing a navigation must not outrun — so a pointerdown on an in-app link,
 * a back/forward, or the tab going away all cash it in early. pointerdown (not
 * click) so the invalidation is queued before the router starts resolving the
 * destination. The one navigation it does not flush on is one heading into a
 * route that renders nothing from the server — see routeRendersNoServerData.
 *
 * Renders nothing; mounted once from the app shell.
 */
export default function TenantDataFreshness() {
  const router = useRouter();

  useEffect(() => {
    setCacheRefresher(() => router.refresh());

    const flushOnLinkPress = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a");
      // Same-origin, in-app hrefs only; "//host" is another origin.
      const href = anchor?.getAttribute("href");
      if (!href?.startsWith("/") || href.startsWith("//")) return;
      // Heading somewhere that renders nothing from the server — the two
      // editors — so there is no payload for a refresh to correct. Leave the
      // invalidation pending; the navigation that lands on a server-rendered
      // route is the one that flushes it. This is what keeps item-to-item and
      // date-to-date navigation from paying for an RSC render of the chrome
      // alongside the /edit-data fetch it is actually waiting on.
      if (routeRendersNoServerData(href)) return;
      flushTenantDataMutations();
    };
    const flushNow = () => flushTenantDataMutations();
    const flushOnHide = () => {
      if (document.visibilityState === "hidden") flushTenantDataMutations();
    };

    // Capture phase: run before anything that might stop propagation.
    document.addEventListener("pointerdown", flushOnLinkPress, true);
    window.addEventListener("popstate", flushNow);
    document.addEventListener("visibilitychange", flushOnHide);
    return () => {
      document.removeEventListener("pointerdown", flushOnLinkPress, true);
      window.removeEventListener("popstate", flushNow);
      document.removeEventListener("visibilitychange", flushOnHide);
      setCacheRefresher(null);
    };
  }, [router]);

  return null;
}
