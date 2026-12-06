"use client";

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The mount fade-and-rise the admin pages open with, in CSS.
 *
 * Every settings page used `motion.div` from framer-motion for this, and for
 * nothing else — the same three props each time: fade from transparent, slide
 * a few pixels, 0.4s, sometimes with a stagger delay. That put the whole
 * animation library in the first-paint chunk of eight pages to move a card
 * twelve pixels, in the same files that lazily import GuidedTour *because*
 * framer-motion is heavy.
 *
 * There is no exit animation here, and that is what makes CSS sufficient:
 * exits are what AnimatePresence is for, and the components that genuinely
 * animate on unmount still use it.
 *
 * Unlike the props it replaces, this honours `prefers-reduced-motion`.
 */
export function FadeIn({
  y = 12,
  delay = 0,
  className,
  style,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "style" | "className" | "children"> & {
  /** Pixels to rise from. Negative slides down into place, as page headers do. */
  y?: number;
  /** Seconds, for staggering a column of cards. */
  delay?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  return (
    <div
      // Everything else reaches the div. TypeScript does not check hyphenated
      // attributes on a component, so `data-tour` (the guided tours' and the
      // settings-review banner's scroll target) was accepted here and silently
      // dropped — those tours and links found nothing.
      {...rest}
      className={cn("fade-in-rise", className)}
      style={
        {
          ...style,
          "--fade-in-y": `${y}px`,
          ...(delay ? { animationDelay: `${delay}s` } : {}),
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}
