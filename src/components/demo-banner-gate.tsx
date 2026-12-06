"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

import DemoBanner from "@/components/demo-banner";
import { bannerOffset } from "@/lib/banners";
import { isDemoPath } from "@/lib/demo/constants";

/**
 * Shows the /demo strip only on demo routes and keeps `--banner-offset` in
 * sync on client navigations. AppShell sets the offset server-side from
 * `x-route-path`, which does not update when Next client-navigates away from
 * /demo — without this gate the strip (and extra offset) could stick on /signup.
 */
export default function DemoBannerGate({
  impersonating,
}: {
  impersonating: boolean;
}) {
  const pathname = usePathname();
  const onDemo = isDemoPath(pathname);

  useEffect(() => {
    const offset = bannerOffset({ impersonating, demo: onDemo });
    document.documentElement.style.setProperty("--banner-offset", `${offset}px`);
  }, [impersonating, onDemo]);

  if (!onDemo) return null;
  return <DemoBanner />;
}
