"use client";

import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * "Add motion" for an agenda item or section the agenda gave no recommended
 * action. Drawn only by the minutes editors (Minutes Mode column, Form and
 * Cards); the agenda itself never offers it. The caller decides when it shows
 * — see itemOffersAddMotion / sectionOffersAddMotion in minutes-motion.ts.
 */
export default function AddMotionButton({
  label = "Add motion",
  onClick,
  className,
}: {
  label?: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-dashed border-primary-300 bg-card px-4 text-[1rem] font-medium text-primary-700 transition-colors hover:bg-primary-50",
        className,
      )}
    >
      <Plus className="size-4 shrink-0" aria-hidden />
      {label}
    </button>
  );
}

/** Takes an added motion back out — shown under a motion the secretary added. */
export function RemoveMotionButton({ onClick }: { onClick: () => void }) {
  return (
    <div className="flex justify-end border-t border-border-light px-2 py-1">
      <button
        type="button"
        onClick={onClick}
        className="min-h-9 rounded-md px-3 text-sm text-text-muted transition-colors hover:bg-black/5 hover:text-foreground"
      >
        Remove motion
      </button>
    </div>
  );
}
