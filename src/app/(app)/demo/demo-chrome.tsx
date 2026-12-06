"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { RoleProvider } from "@/lib/role-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DEMO_BRAND_LOGO, DEMO_DISTRICT_NAME, DEMO_SLUG } from "@/lib/demo/constants";
import { DEMO_USER } from "@/lib/demo/seed";
import {
  demoFeatureForPath,
  isDemoReachable,
  onDemoNotice,
  rememberDemoRoute,
  showDemoNotice,
  type DemoNotice,
} from "@/lib/demo/notice";

/**
 * Stops a click on a link the demo can't follow — the editor's links to the
 * dashboard, the viewer's minutes button, anything built from the real
 * product's routes — and raises the "not in the demo" dialog instead.
 *
 * Capture phase, so it runs before Next's <Link> handler; preventDefault
 * there is what keeps the router from navigating. Only same-origin page links
 * are judged: files, blobs, mail and other sites pass through untouched.
 */
function guardDeadLinks(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return;
  const anchor = (event.target as Element | null)?.closest?.("a[href]");
  if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download")) return;
  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return;
  }
  if (url.origin !== window.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (isDemoReachable(url.pathname)) return;
  event.preventDefault();
  event.stopPropagation();
  showDemoNotice({ kind: "elsewhere", feature: demoFeatureForPath(url.pathname) });
}

/**
 * The demo's RoleProvider + locked-feature dialog.
 *
 * The full-width Demo strip lives in AppShell (see DemoBanner) so it can
 * participate in `--banner-offset` like the preview and impersonation
 * banners. This wrapper only supplies the borrowed editor's identity and
 * turns `demo-locked` answers into a signup prompt.
 *
 *  - `tenantSlug` is "demo", which is what sends every `createApi` call to
 *    `/demo/api/...` and therefore to the shim rather than the network.
 *  - `isProEnabled` is false, which is what draws every AI tool in the Tools
 *    menu disabled with a Pro badge. That is the editor's existing `locked`
 *    path (meeting-tools-menu.tsx), not a demo-specific branch.
 *
 * The real app sidebar still renders (demo is not chromeless). NavBar detects
 * the demo path and paints seeded identity + meeting shortcuts with inert
 * links, so Dashboard/Archive/etc. look right without navigating away.
 *
 * `role` is SUPERUSER because the demo is the district secretary's seat: it is
 * a claim about which UI to draw, and there is no data behind it that anyone
 * else's session could reach.
 */
export default function DemoChrome({ children }: { children: React.ReactNode }) {
  const [notice, setNotice] = useState<DemoNotice | null>(null);
  const pathname = usePathname();

  // Every dead end in the demo — an action that needs a server, or a way to a
  // part of the product the demo doesn't have — lands in this one dialog.
  // See src/lib/demo/notice.ts for who raises them.
  useEffect(() => onDemoNotice(setNotice), []);

  useEffect(() => {
    document.addEventListener("click", guardDeadLinks, true);
    return () => document.removeEventListener("click", guardDeadLinks, true);
  }, []);

  // Where the catch-all page sends a visitor back to after a programmatic
  // navigation (the editor's back arrow) to a page the demo doesn't have.
  useEffect(() => rememberDemoRoute(pathname), [pathname]);

  const close = () => setNotice(null);

  return (
    <RoleProvider
      user={DEMO_USER}
      plan="DEFAULT"
      isProEnabled={false}
      isMultiTenant={true}
      districtName={DEMO_DISTRICT_NAME}
      brandLogo={DEMO_BRAND_LOGO}
      tenantSlug={DEMO_SLUG}
      isLibraryEnabled={false}
    >
      {children}

      <Dialog open={notice !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent className="p-6 flex flex-col gap-4 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{notice?.feature} isn&apos;t in the demo</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-left">
                {notice?.kind === "server" ? (
                  <p>
                    {notice.feature} needs a server — to publish an agenda to a
                    public URL, store a file, or run a model. The demo runs
                    entirely in your browser, so it stops here rather than
                    pretending.
                  </p>
                ) : (
                  <p>
                    The demo is the agenda builder and the immersive agenda
                    view. The dashboard, archive, minutes and settings live in
                    the real product.
                  </p>
                )}
                <p>
                  Everything else on this page is the real editor. Signing up is
                  free and takes about a minute.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Keep looking around
            </Button>
            <Button asChild>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load out of the demo on purpose; the rule also mistakes /signup for the /{slug} page in src/app/[tenant]. */}
              <a href="/signup">Sign up free</a>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </RoleProvider>
  );
}
