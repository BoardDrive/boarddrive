"use client";

import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "@/lib/utils";

const Popover = PopoverPrimitive.Root;
const PopoverTrigger = PopoverPrimitive.Trigger;
const PopoverAnchor = PopoverPrimitive.Anchor;
const PopoverClose = PopoverPrimitive.Close;

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    /**
     * Where the Portal mounts. Pass the enclosing modal Dialog's own content
     * node when nesting a Popover inside one — see the note on
     * pointer-events-auto below for why. Defaults to `document.body`
     * (Radix's own default) for every other call site.
     */
    container?: HTMLElement | null;
  }
>(({ className, align = "center", sideOffset = 4, container, ...props }, ref) => (
  <PopoverPrimitive.Portal container={container}>
    <PopoverPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        // pointer-events-auto: a modal Radix Dialog sets `pointer-events: none`
        // on <body> while open and re-enables it only on its own DialogContent.
        // A Popover portalled to body (the default when `container` above is
        // unset) inherits that `none` and silently eats every click — it still
        // paints on top, but nothing under its content is clickable. Passing
        // `container` (the enclosing DialogContent) avoids this AND a second,
        // worse bug: the Dialog's focus trap treats focus moving into a
        // body-portalled Popover as leaving the modal and yanks it back,
        // closing the Popover on the first click inside it. This class stays
        // as a defensive no-op fallback for Popovers that don't pass a
        // container (every other current call site, none of them nested in a
        // Dialog).
        "pointer-events-auto z-50 w-72 origin-[--radix-popover-content-transform-origin] rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
        className
      )}
      {...props}
    />
  </PopoverPrimitive.Portal>
));
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor, PopoverClose };
