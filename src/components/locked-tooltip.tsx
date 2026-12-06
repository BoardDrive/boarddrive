"use client";

import { type ReactNode } from "react";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";

// Hover/focus tooltip explaining why a control is disabled by a parent's
// privacy setting. Built on the shadcn Tooltip (Radix), which portals the
// bubble to document.body so it escapes ancestor `overflow: hidden`
// containers (e.g. the agenda-editor section card).
export function LockedTooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="relative inline-flex">{children}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[220px] text-center">{text}</TooltipContent>
    </Tooltip>
  );
}
