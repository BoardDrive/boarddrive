"use client";

import { ensureDemoApiShim } from "@/lib/demo/shim";
import DemoChrome from "./demo-chrome";

/**
 * The no-login demo. See src/lib/demo/constants.ts for how it works.
 *
 * The shim is installed during this layout's RENDER, not in an effect: React
 * runs a child's effects before its parent's, so an effect here would install
 * after the editor below had already fired its first data fetch — and that one
 * would go to the network. `ensureDemoApiShim` is idempotent and does nothing
 * on the server.
 */
export default function DemoLayout({ children }: { children: React.ReactNode }) {
  ensureDemoApiShim();
  return <DemoChrome>{children}</DemoChrome>;
}
