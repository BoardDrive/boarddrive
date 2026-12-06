"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";

import {
  demoFeatureForPath,
  demoRouteMeetingId,
  lastDemoRoute,
  showDemoNotice,
} from "@/lib/demo/notice";
import { getDemoState } from "@/lib/demo/store";

/**
 * Anything under /demo that the demo does not implement.
 *
 * Links to these are stopped before they navigate (DemoChrome's link guard),
 * so what lands here is a programmatic navigation — the editor's back arrow
 * and close button `router.push` to the dashboard. Rather than a page of its
 * own, the visitor is put back where they were and shown the same "isn't in
 * the demo" dialog every other dead end raises.
 *
 * The one exception is a visitor whose last page is gone — they deleted the
 * meeting, and the editor sent them to the dashboard. They meant to leave, so
 * they go to /demo (the next agenda, re-seeded if none is left) without a
 * dialog telling them the dashboard is missing.
 */
export default function DemoElsewherePage() {
  const router = useRouter();
  const pathname = usePathname();
  // Development's strict mode runs this effect twice, and a second
  // router.back() would walk the visitor off the demo entirely.
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const last = lastDemoRoute();
    const meetingId = last ? demoRouteMeetingId(last) : null;
    const lastStillExists =
      last !== null &&
      (meetingId === null || getDemoState().meetings.some((m) => m.id === meetingId));

    if (lastStillExists) {
      showDemoNotice({ kind: "elsewhere", feature: demoFeatureForPath(pathname) });
      // Back, not replace: it drops the dead entry from history, so the
      // browser's own Back button doesn't then land on the same page twice.
      router.back();
    } else if (last !== null) {
      router.replace("/demo");
    } else {
      // Cold load of a URL the demo doesn't have — a shared or bookmarked link.
      showDemoNotice({ kind: "elsewhere", feature: demoFeatureForPath(pathname) });
      router.replace("/demo");
    }
  }, [pathname, router]);

  return null;
}
