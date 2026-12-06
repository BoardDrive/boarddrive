"use client";

import dynamic from "next/dynamic";
import { useDownloadTasks } from "@/lib/download-context";

export interface TileColors {
  fg: string;
  fgActive: string;
  activeBg: string;
  dividerColor: string;
  isDark: boolean;
}

/**
 * The tile carries framer-motion, and this dock is mounted on every page of the
 * app — so importing it statically put an animation runtime in the root chunk
 * for a component that renders nothing until someone downloads something. It is
 * fetched on first use instead.
 *
 * `ssr: false` because a tile only ever exists in response to a click; there is
 * never one to render on the server.
 */
const DownloadTile = dynamic(() => import("@/components/download-tile"), {
  ssr: false,
});

/**
 * Top-right download shelf — hangs from the browser chrome the way a
 * downloads panel does, not from the sidebar. Always mounted so the packet
 * modal can shrink toward this corner even before a tile exists.
 */
export function DownloadDock() {
  const { tasks } = useDownloadTasks();
  const visible = tasks.filter((t) => t.tileEntrance !== "deferred");
  const ordered = [...visible].reverse();

  return (
    <div
      data-download-handoff-target
      className="pointer-events-none fixed top-[calc(3.5rem+0.5rem+var(--banner-offset,0px))] right-3 z-[60] flex w-72 max-w-[calc(100vw-1.5rem)] flex-col md:top-[calc(0.5rem+var(--banner-offset,0px))] md:right-4"
      style={{ zoom: "calc(1 / var(--reader-font-scale, 1))" }}
      aria-live="polite"
    >
      {ordered.map((task) => (
        <DownloadTile key={task.id} task={task} />
      ))}
    </div>
  );
}
