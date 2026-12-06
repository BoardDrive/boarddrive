"use client";

import type { ReactNode } from "react";
import ItemsLayout from "@/app/(app)/meetings/[id]/items/layout";

/** Pass-through — quick-nav mounts one level up in `demo/meetings/[id]/layout`. */
export default function DemoItemsLayout({ children }: { children: ReactNode }) {
  return <ItemsLayout>{children}</ItemsLayout>;
}
