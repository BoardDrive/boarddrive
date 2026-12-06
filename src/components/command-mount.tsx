"use client";

import dynamic from "next/dynamic";
import { useCommandPanel } from "@/lib/command-context";

/**
 * Holds the command panel out of the app-wide bundle until someone opens it.
 *
 * Same reasoning as `HelpMount`: the panel pulls in framer-motion and its own
 * card rendering, and it is dormant until the nav rail's button calls
 * `openPanel()`. Gated on `everOpened` rather than `open` so closing it keeps
 * the component mounted — that preserves both the exit animation and, more
 * importantly, the conversation, which is the whole point of a panel that
 * survives navigation.
 */
const CommandPanel = dynamic(() => import("./command-panel"), { ssr: false });

export default function CommandMount() {
  const { everOpened } = useCommandPanel();
  if (!everOpened) return null;
  return <CommandPanel />;
}
