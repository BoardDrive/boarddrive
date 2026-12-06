"use client";

import type { ReactNode } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-is-mobile";

interface ResponsiveMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trigger button, adopted by whichever surface is in play (`asChild`). */
  trigger: ReactNode;
  /** Accessible name for the drawer — the menus label their own sections. */
  title: string;
  /** Classes for the desktop popover panel. Not applied to the drawer, which
   *  is always full-bleed. */
  panelClassName?: string;
  align?: "start" | "center" | "end";
  /** Shift the desktop popover along the alignment axis (Radix `alignOffset`). */
  alignOffset?: number;
  /** Keep the desktop popover inside the viewport (Radix `collisionPadding`). */
  collisionPadding?: number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;
  children: ReactNode;
}

/**
 * A menu that is a popover on desktop and a bottom sheet on mobile — the same
 * surface the editor's "More" formatting sheet uses
 * (`tiptap-mobile-toolbar.tsx`), so a thumb reaching for a menu on a phone
 * always gets a drawer rising from the bottom rather than a floating panel
 * pinned to a trigger at the top of the screen.
 *
 * Both branches render the same `children`, so a menu written once works on
 * both. Only one is mounted at a time, and `useIsMobile()` reports `false`
 * until it has run on the client, so the server and the first client render
 * agree on the popover branch and hydration stays quiet.
 */
export function ResponsiveMenu({
  open,
  onOpenChange,
  trigger,
  title,
  panelClassName,
  align = "end",
  alignOffset = 0,
  collisionPadding,
  children,
}: ResponsiveMenuProps) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent
          overlayClassName="bg-black/40"
          className="fixed inset-x-0 bottom-0 left-0 top-auto z-50 flex max-h-[85vh] w-full max-w-none translate-x-0 translate-y-0 flex-col rounded-none rounded-t-2xl border-t p-0 shadow-lg data-[state=closed]:slide-out-to-bottom-8 data-[state=open]:slide-in-from-bottom-8"
          style={{ borderColor: "var(--border)", background: "var(--card)" }}
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <div
            className="mx-auto mb-1 mt-2.5 h-1 w-9 shrink-0 rounded-full"
            style={{ background: "var(--border)" }}
          />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(1rem,env(safe-area-inset-bottom))]">
            {children}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={cn(panelClassName)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
