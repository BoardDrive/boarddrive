"use client";

import type { Variants } from "framer-motion";
import { motion, useAnimation } from "framer-motion";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface SquareArrowUpIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface SquareArrowUpIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

// Translate only — never animate the SVG `d` attribute. framer-motion's path
// morpher throws SyntaxError: Invalid or unexpected token when it tries to
// interpolate path strings (the motion/react demo this came from can; ours
// cannot), and that blew up the edit-item page as soon as Move mounted.
const PATH_VARIANTS: Variants = {
  normal: { translateY: 0 },
  animate: {
    translateY: [0, 3, 0],
    transition: { duration: 0.4 },
  },
};

const STEM_VARIANTS: Variants = {
  normal: { translateY: 0 },
  animate: {
    translateY: [0, 3, 0],
    transition: { duration: 0.4 },
  },
};

/**
 * Square-arrow-up icon that bounces its arrow on hover. Same handle API as
 * the other animated nav icons so a parent can drive it from a larger hit
 * target. Uses framer-motion like ArrowLeftIcon / XIcon (not motion/react).
 */
const SquareArrowUpIcon = forwardRef<
  SquareArrowUpIconHandle,
  SquareArrowUpIconProps
>(({ onMouseEnter, onMouseLeave, className, size = 28, ...props }, ref) => {
  const controls = useAnimation();
  const isControlledRef = useRef(false);

  useImperativeHandle(ref, () => {
    isControlledRef.current = true;
    return {
      startAnimation: () => controls.start("animate"),
      stopAnimation: () => controls.start("normal"),
    };
  });

  const handleMouseEnter = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isControlledRef.current) {
        onMouseEnter?.(e);
      } else {
        controls.start("animate");
      }
    },
    [controls, onMouseEnter]
  );

  const handleMouseLeave = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isControlledRef.current) {
        onMouseLeave?.(e);
      } else {
        controls.start("normal");
      }
    },
    [controls, onMouseLeave]
  );

  return (
    <div
      className={cn("inline-flex items-center justify-center", className)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      {...props}
    >
      <svg
        fill="none"
        height={size}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect height="18" rx="2" width="18" x="3" y="3" />
        <motion.path
          animate={controls}
          d="m16 12-4-4-4 4"
          initial="normal"
          variants={PATH_VARIANTS}
        />
        <motion.path
          animate={controls}
          d="M12 16V8"
          initial="normal"
          variants={STEM_VARIANTS}
        />
      </svg>
    </div>
  );
});

SquareArrowUpIcon.displayName = "SquareArrowUpIcon";

export { SquareArrowUpIcon };
