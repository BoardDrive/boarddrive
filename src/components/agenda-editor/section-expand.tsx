"use client";

import { motion, useReducedMotion } from "framer-motion";
import { ChevronDown } from "lucide-react";

/**
 * Section expand/collapse motion, shared by the list and board views.
 *
 * One curve for both the panel and its chevron: ease-in-out quint, which holds
 * for a beat, moves fast, then lands softly. The chevron runs longer than
 * the panel so it settles after the content does.
 */
export const SECTION_EXPAND_EASE = [0.83, 0, 0.17, 1] as const;
const PANEL_DURATION = 0.35;
const ICON_DURATION = 0.45;

/** Transition for the section body. Instant when the reader asks for reduced motion. */
export function useSectionPanelTransition() {
  const reduce = useReducedMotion();
  return reduce
    ? { duration: 0 }
    : { duration: PANEL_DURATION, ease: SECTION_EXPAND_EASE };
}

/**
 * Toggle chevron: points right when collapsed and twists a quarter turn (90°)
 * to point down when expanded — and back the same way on collapse.
 */
export function SectionExpandIcon({
  collapsed,
  className,
}: {
  collapsed: boolean;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      className="inline-flex"
      initial={false}
      animate={{ rotate: collapsed ? -90 : 0 }}
      transition={reduce ? { duration: 0 } : { duration: ICON_DURATION, ease: SECTION_EXPAND_EASE }}
      aria-hidden
    >
      <ChevronDown className={className} />
    </motion.span>
  );
}
