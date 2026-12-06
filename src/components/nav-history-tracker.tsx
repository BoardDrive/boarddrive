"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { recordPath } from "@/lib/nav-history";

/**
 * Records every visited path so a screen can offer a Back that returns to
 * whatever actually led there. Renders nothing; mounted once in AppShell so no
 * individual page has to remember to announce itself. See `@/lib/nav-history`.
 */
export default function NavHistoryTracker() {
  const pathname = usePathname();

  useEffect(() => {
    recordPath(pathname);
  }, [pathname]);

  return null;
}
